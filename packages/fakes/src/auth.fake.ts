import {
  BudgetSchema,
  CITY_CENTRE,
  DEFAULT_CITY,
  EVAL_TOKEN_TTL_DAYS,
  INTERNAL_TOKEN_TTL_MIN,
  SESSION_TTL_DAYS,
  err,
  ok,
  okVoid,
  type AuthContext,
  type AuthService,
  type City,
  type EvalTokenRequest,
  type GuardrailService,
  type LoginRequest,
  type Profile,
  type Result,
  type SignupRequest,
  type TokenInfo,
  type TokenKind,
  type User,
} from '@twiggy/contracts';
import type { FakeContext, FakeToken, FakeUser } from './store';

// FAKE AuthService. Passwords are kept in memory in plain text and tokens are
// not hashed: never use outside tests and local development. the auth module builds
// the real service.

const DAY = 86_400_000;

export class FakeAuthService implements AuthService {
  constructor(
    private readonly ctx: FakeContext,
    private readonly guards: GuardrailService,
  ) {}

  private get store() {
    return this.ctx.store;
  }

  private publicUser(u: FakeUser): User {
    return { id: u.id, email: u.email, is_eval: u.is_eval, created_at: u.created_at };
  }

  /** Issue a token of any kind (test helper). */
  issueToken(userId: string, kind: TokenKind, ttlMs: number | null, label: string | null = null): FakeToken {
    const now = this.ctx.clock.now();
    const t: FakeToken = {
      id: this.ctx.ids.id('tok'),
      token: this.ctx.ids.token(),
      userId,
      kind,
      label,
      createdAt: now,
      expiresAt: ttlMs === null ? null : new Date(now.getTime() + ttlMs),
      revokedAt: null,
      lastUsedAt: null,
    };
    this.store.tokens.set(t.token, t);
    return t;
  }

  private info(t: FakeToken): TokenInfo {
    const iso = (d: Date | null) => (d ? d.toISOString() : null);
    return { id: t.id, kind: t.kind, label: t.label, created_at: t.createdAt.toISOString(), expires_at: iso(t.expiresAt), revoked_at: iso(t.revokedAt), last_used_at: iso(t.lastUsedAt) };
  }

  /** Create a user with a complete profile. Shared by signup, eval tokens and test helpers. */
  createUser(input: { email?: string | null; password?: string | null; isEval: boolean; diet: string; allergens?: readonly string[] | null; city?: string | null; budget?: number | null; addressText?: string }): Result<{ user: FakeUser; profile: Profile }> {
    const diet = this.guards.normaliseDiet(input.diet);
    if (!diet) return err('UNKNOWN_DIET', `Unknown diet "${input.diet}". Use veg, jain, eggetarian or nonveg.`);
    let city: City = DEFAULT_CITY;
    if (input.city != null && input.city.trim() !== '') {
      const c = this.guards.normaliseCity(input.city);
      if (!c) return err('UNKNOWN_CITY', `Unknown city "${input.city}".`);
      city = c;
    }
    const budget = input.budget ?? null;
    if (budget !== null && !BudgetSchema.safeParse(budget).success) {
      return err('VALIDATION_ERROR', 'Budget must be a whole number of rupees above 0, or null for no budget.');
    }
    const norm = this.guards.normaliseAllergens(input.allergens ?? []);
    const now = this.ctx.clock.now().toISOString();
    const user: FakeUser = { id: this.ctx.ids.id('usr'), email: input.email ?? null, password: input.password ?? null, is_eval: input.isEval, created_at: now };
    const [lat, lng] = CITY_CENTRE[city];
    const profile: Profile = {
      user_id: user.id,
      diet,
      allergens: norm.allergens,
      custom_allergens: norm.custom,
      budget,
      address: { text: input.addressText ?? `${city} city centre`, city, lat, lng },
      updated_at: now,
    };
    this.store.users.set(user.id, user);
    this.store.profiles.set(user.id, profile);
    return ok({ user, profile });
  }

  async signup(input: SignupRequest) {
    const email = input.email.trim().toLowerCase();
    if ([...this.store.users.values()].some((u) => u.email === email)) return err('EMAIL_TAKEN', 'That email is already registered.');
    const created = this.createUser({ email, password: input.password, isEval: false, diet: input.diet, allergens: input.allergens, city: input.city, budget: input.budget, addressText: input.address_text });
    if (!created.ok) return created;
    const session = this.issueToken(created.value.user.id, 'session', SESSION_TTL_DAYS * DAY);
    return ok({ user: this.publicUser(created.value.user), profile: created.value.profile, sessionToken: session.token });
  }

  async login(input: LoginRequest) {
    const email = input.email.trim().toLowerCase();
    const user = [...this.store.users.values()].find((u) => u.email === email);
    if (!user || user.password !== input.password) return err('INVALID_CREDENTIALS', 'Email or password is wrong.');
    const session = this.issueToken(user.id, 'session', SESSION_TTL_DAYS * DAY);
    return ok({ user: this.publicUser(user), profile: this.store.profiles.get(user.id)!, sessionToken: session.token });
  }

  async logout(sessionToken: string) {
    const t = this.store.tokens.get(sessionToken);
    if (t && t.kind === 'session') t.revokedAt = this.ctx.clock.now();
  }

  async authenticate(token: string | null | undefined, kinds?: readonly AuthContext['kind'][]): Promise<Result<AuthContext>> {
    const t = token ? this.store.tokens.get(token) : undefined;
    const now = this.ctx.clock.now();
    if (!t || t.revokedAt || (t.expiresAt && t.expiresAt <= now) || (kinds && !kinds.includes(t.kind))) {
      return err('UNAUTHORIZED', 'Missing, invalid, expired or revoked token.');
    }
    t.lastUsedAt = now;
    const user = this.store.users.get(t.userId)!;
    return ok({ userId: t.userId, tokenId: t.id, kind: t.kind, isEval: user.is_eval });
  }

  async getUser(userId: string) {
    const u = this.store.users.get(userId);
    return u ? ok(this.publicUser(u)) : err('UNAUTHORIZED', 'Unknown user.');
  }

  async createToken(userId: string, input: { label: string; expiresInMinutes?: number | null }) {
    const t = this.issueToken(userId, 'mcp', input.expiresInMinutes ? input.expiresInMinutes * 60_000 : null, input.label);
    return ok({ token: t.token, info: this.info(t) });
  }

  async listTokens(userId: string) {
    return ok([...this.store.tokens.values()].filter((t) => t.userId === userId && t.kind === 'mcp').map((t) => this.info(t)));
  }

  async revokeToken(userId: string, tokenId: string) {
    const t = [...this.store.tokens.values()].find((x) => x.id === tokenId && x.userId === userId);
    if (!t) return err('TOKEN_NOT_FOUND', 'No such token.');
    t.revokedAt = this.ctx.clock.now();
    return okVoid();
  }

  async createEvalToken(input: EvalTokenRequest) {
    const created = this.createUser({ isEval: true, diet: input.diet, allergens: input.allergens, city: input.city, budget: input.budget });
    if (!created.ok) return created;
    const t = this.issueToken(created.value.user.id, 'eval', EVAL_TOKEN_TTL_DAYS * DAY);
    return ok({ token: t.token, userId: created.value.user.id });
  }

  async createInternalToken(userId: string) {
    const t = this.issueToken(userId, 'internal', INTERNAL_TOKEN_TTL_MIN * 60_000);
    return ok({ token: t.token, expiresAt: t.expiresAt!.toISOString() });
  }
}
