import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import {
  EVAL_TOKEN_TTL_DAYS,
  INTERNAL_TOKEN_TTL_MIN,
  MAX_TOKEN_TTL_MIN,
  SESSION_TTL_DAYS,
  err,
  ok,
  okVoid,
  type AuthContext,
  type AuthService,
  type Clock,
  type EvalTokenRequest,
  type IdGenerator,
  type LoginRequest,
  type Profile,
  type Result,
  type SignupRequest,
  type TokenInfo,
  type TokenKind,
  type User,
} from '@twiggy/contracts';
import { profiles, tokens, users, type Database, type DbExecutor } from '@twiggy/db';
import { hasControlChars, loadProfile, resolveNewProfile, type ProfileFields } from '../profile/repo';
import { createPasswordHasher, type PasswordHasher, type ScryptParams } from './password';
import { hashToken, looksLikeToken } from './tokens';

// AuthService on Postgres (LLD 4, 4.1). Passwords: scrypt. Tokens: opaque
// random strings stored only as SHA-256 hashes. Time and ids are injected.

const DAY_MS = 86_400_000;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;
const MAX_LABEL = 100;
/** Active MCP tokens one user may hold. */
export const MAX_ACTIVE_MCP_TOKENS = 50;
/** last_used_at is written at most this often per token, so reads stay cheap. */
const LAST_USED_RESOLUTION_MS = 60_000;

const TTL_MS: Record<TokenKind, number | null> = {
  session: SESSION_TTL_DAYS * DAY_MS,
  mcp: null,
  eval: EVAL_TOKEN_TTL_DAYS * DAY_MS,
  internal: INTERNAL_TOKEN_TTL_MIN * 60_000,
};

type UserRow = typeof users.$inferSelect;
type TokenRow = typeof tokens.$inferSelect;

const unauthorized = () => err('UNAUTHORIZED', 'Missing, invalid, expired or revoked token.');
const invalidCredentials = () => err('INVALID_CREDENTIALS', 'Email or password is wrong.');
const emailTaken = () =>
  err('EMAIL_TAKEN', 'That email is already registered.', { next_step: 'Log in instead, or use another email.' });

function publicUser(u: UserRow): User {
  return { id: u.id, email: u.email, is_eval: u.isEval, created_at: u.createdAt.toISOString() };
}

function tokenInfo(t: TokenRow): TokenInfo {
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return {
    id: t.id,
    kind: t.kind as TokenKind,
    label: t.label,
    created_at: t.createdAt.toISOString(),
    expires_at: iso(t.expiresAt),
    revoked_at: iso(t.revokedAt),
    last_used_at: iso(t.lastUsedAt),
  };
}

/** Postgres unique violation (23505), through drizzle's error wrapper. */
function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error, i = 0; e && i < 5; e = (e as { cause?: unknown }).cause, i++) {
    if ((e as { code?: unknown }).code === '23505') return true;
  }
  return false;
}

export interface AuthServiceDeps {
  db: Database;
  clock: Clock;
  ids: IdGenerator;
  /** Defaults to scrypt with DEFAULT_SCRYPT_PARAMS. */
  passwords?: PasswordHasher;
  /** Shortcut for `passwords: createPasswordHasher(scrypt)`, e.g. cheap parameters in tests. */
  scrypt?: ScryptParams;
}

export function createAuthService(deps: AuthServiceDeps): AuthService {
  const { db, clock, ids } = deps;
  const passwords = deps.passwords ?? createPasswordHasher(deps.scrypt);
  // Compute the dummy hash now, so the first unknown-email login costs the same as later ones.
  passwords.warmUp().catch((e: unknown) => console.error('[auth] password warm-up failed', e instanceof Error ? e.message : e));

  async function issueToken(
    tx: DbExecutor,
    userId: string,
    kind: TokenKind,
    label: string | null = null,
    ttl: number | null = TTL_MS[kind],
  ): Promise<{ token: string; row: TokenRow }> {
    const now = clock.now();
    const token = ids.token();
    const [row] = await tx
      .insert(tokens)
      .values({
        id: ids.id('tok'),
        userId,
        tokenHash: hashToken(token),
        kind,
        label,
        createdAt: now,
        expiresAt: ttl === null ? null : new Date(now.getTime() + ttl),
      })
      .returning();
    return { token, row: row! };
  }

  /** Insert user and profile in one transaction step. */
  async function insertUser(
    tx: DbExecutor,
    user: { email: string | null; passwordHash: string | null; isEval: boolean },
    fields: ProfileFields,
  ): Promise<{ user: UserRow; profile: Profile }> {
    const now = clock.now();
    const [row] = await tx
      .insert(users)
      .values({ id: ids.id('usr'), email: user.email, passwordHash: user.passwordHash, isEval: user.isEval, createdAt: now })
      .returning();
    await tx.insert(profiles).values({
      userId: row!.id,
      diet: fields.diet,
      allergens: fields.allergens,
      customAllergens: fields.customAllergens,
      budget: fields.budget,
      addressText: fields.addressText,
      city: fields.city,
      lat: fields.lat,
      lng: fields.lng,
      updatedAt: now,
    });
    const profile = await loadProfile(tx, row!.id);
    return { user: row!, profile: profile! };
  }

  async function findByEmail(email: string): Promise<UserRow | null> {
    const [row] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    return row ?? null;
  }

  return {
    async signup(input: SignupRequest) {
      const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
      if (!email || !email.includes('@') || hasControlChars(email)) {
        return err('VALIDATION_ERROR', 'A valid email is required.', { details: { field: 'email' } });
      }
      if (typeof input.password !== 'string' || input.password.length < MIN_PASSWORD || input.password.length > MAX_PASSWORD) {
        return err('VALIDATION_ERROR', `Password must be ${MIN_PASSWORD} to ${MAX_PASSWORD} characters.`, { details: { field: 'password' } });
      }
      const fields = resolveNewProfile({
        diet: input.diet,
        allergens: input.allergens,
        city: input.city,
        budget: input.budget,
        addressText: input.address_text,
      });
      if (!fields.ok) return fields;
      if (await findByEmail(email)) return emailTaken();
      const passwordHash = await passwords.hash(input.password);
      try {
        const created = await db.transaction(async (tx) => {
          const u = await insertUser(tx, { email, passwordHash, isEval: false }, fields.value);
          const session = await issueToken(tx, u.user.id, 'session');
          return { ...u, sessionToken: session.token };
        });
        return ok({ user: publicUser(created.user), profile: created.profile, sessionToken: created.sessionToken });
      } catch (error) {
        if (isUniqueViolation(error)) return emailTaken();
        throw error;
      }
    },

    async login(input: LoginRequest) {
      const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
      const password = typeof input.password === 'string' ? input.password : '';
      // An email with control characters cannot be stored, so it is unknown
      // (and NUL would make Postgres reject the query).
      const user = email && !hasControlChars(email) ? await findByEmail(email) : null;
      // Unknown email, eval user (no password) and over-long password all do
      // the same scrypt work as a real check and give the same error.
      if (!user || !user.passwordHash || password.length > MAX_PASSWORD) {
        await passwords.verifyDummy(password.slice(0, MAX_PASSWORD));
        return invalidCredentials();
      }
      if (!(await passwords.verify(password, user.passwordHash))) return invalidCredentials();
      const session = await issueToken(db, user.id, 'session');
      const profile = await loadProfile(db, user.id);
      if (!profile) return invalidCredentials();
      return ok({ user: publicUser(user), profile, sessionToken: session.token });
    },

    async logout(sessionToken: string) {
      if (!looksLikeToken(sessionToken)) return;
      await db
        .update(tokens)
        .set({ revokedAt: clock.now() })
        .where(and(eq(tokens.tokenHash, hashToken(sessionToken)), eq(tokens.kind, 'session'), isNull(tokens.revokedAt)));
    },

    async authenticate(token, kinds): Promise<Result<AuthContext>> {
      if (!looksLikeToken(token)) return unauthorized();
      const [row] = await db
        .select({ token: tokens, isEval: users.isEval })
        .from(tokens)
        .innerJoin(users, eq(users.id, tokens.userId))
        .where(eq(tokens.tokenHash, hashToken(token)))
        .limit(1);
      const now = clock.now();
      if (!row) return unauthorized();
      const t = row.token;
      if (t.revokedAt || (t.expiresAt && t.expiresAt.getTime() <= now.getTime())) return unauthorized();
      if (kinds && !kinds.includes(t.kind as TokenKind)) return unauthorized();
      if (!t.lastUsedAt || now.getTime() - t.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS) {
        await db.update(tokens).set({ lastUsedAt: now }).where(eq(tokens.id, t.id));
      }
      return ok({ userId: t.userId, tokenId: t.id, kind: t.kind as TokenKind, isEval: row.isEval });
    },

    async getUser(userId: string) {
      const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      return row ? ok(publicUser(row)) : err('UNAUTHORIZED', 'Unknown user.');
    },

    async createToken(userId: string, input: { label: string; expiresInMinutes?: number | null }) {
      const label = typeof input?.label === 'string' ? input.label.trim() : '';
      if (!label || label.length > MAX_LABEL || hasControlChars(label)) {
        return err('VALIDATION_ERROR', `Label must be 1 to ${MAX_LABEL} characters.`, { details: { field: 'label' } });
      }
      const minutes = input.expiresInMinutes ?? null;
      if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_TOKEN_TTL_MIN)) {
        return err('VALIDATION_ERROR', 'A token can last from 1 minute to 1 year.', { details: { field: 'expires_in_minutes' } });
      }
      return db.transaction(async (tx) => {
        // Lock the user row so two concurrent creates cannot both pass the cap.
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
        if (!user) return err('UNAUTHORIZED', 'Unknown user.');
        const now = clock.now();
        const [{ active } = { active: 0 }] = await tx
          .select({ active: sql<number>`count(*)::int` })
          .from(tokens)
          .where(
            and(
              eq(tokens.userId, userId),
              eq(tokens.kind, 'mcp'),
              isNull(tokens.revokedAt),
              sql`(${tokens.expiresAt} IS NULL OR ${tokens.expiresAt} > ${now.toISOString()}::timestamptz)`,
            ),
          );
        if (active >= MAX_ACTIVE_MCP_TOKENS) {
          return err('RATE_LIMITED', `You already have ${MAX_ACTIVE_MCP_TOKENS} active tokens.`, {
            next_step: 'Revoke a token you no longer use, then try again.',
          });
        }
        const issued = await issueToken(tx, userId, 'mcp', label, minutes === null ? null : minutes * 60_000);
        return ok({ token: issued.token, info: tokenInfo(issued.row) });
      });
    },

    async listTokens(userId: string) {
      const rows = await db
        .select()
        .from(tokens)
        .where(and(eq(tokens.userId, userId), eq(tokens.kind, 'mcp')))
        .orderBy(desc(tokens.createdAt), desc(tokens.id));
      return ok(rows.map(tokenInfo));
    },

    async revokeToken(userId: string, tokenId: string) {
      if (typeof tokenId !== 'string' || !tokenId) return err('TOKEN_NOT_FOUND', 'No such token.');
      const rows = await db
        .update(tokens)
        .set({ revokedAt: sql`coalesce(${tokens.revokedAt}, ${clock.now().toISOString()}::timestamptz)` })
        .where(and(eq(tokens.id, tokenId), eq(tokens.userId, userId), eq(tokens.kind, 'mcp')))
        .returning({ id: tokens.id });
      return rows.length ? okVoid() : err('TOKEN_NOT_FOUND', 'No such token.');
    },

    async createEvalToken(input: EvalTokenRequest) {
      const fields = resolveNewProfile({ diet: input?.diet, allergens: input?.allergens, city: input?.city, budget: input?.budget });
      if (!fields.ok) return fields;
      const created = await db.transaction(async (tx) => {
        const u = await insertUser(tx, { email: null, passwordHash: null, isEval: true }, fields.value);
        const issued = await issueToken(tx, u.user.id, 'eval', 'eval');
        return { userId: u.user.id, token: issued.token };
      });
      return ok(created);
    },

    async createInternalToken(userId: string) {
      const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
      if (!user) return err('UNAUTHORIZED', 'Unknown user.');
      const issued = await issueToken(db, userId, 'internal', 'genie');
      return ok({ token: issued.token, expiresAt: issued.row.expiresAt!.toISOString() });
    },
  };
}
