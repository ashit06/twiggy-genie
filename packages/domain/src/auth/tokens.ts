import { createHash } from 'node:crypto';
import { TOKEN_PREFIX } from '@twiggy/contracts';

// Opaque tokens are stored only as SHA-256 hashes (HLD security). The plain
// token is shown once. 256 random bits make a fast hash safe here, unlike
// passwords.

/** Longest token we will hash and look up. Ours are about 47 characters. */
export const MAX_TOKEN_LENGTH = 256;

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Cheap shape check before any database work. */
export function looksLikeToken(token: unknown): token is string {
  return (
    typeof token === 'string' &&
    token.length > TOKEN_PREFIX.length &&
    token.length <= MAX_TOKEN_LENGTH &&
    token.startsWith(TOKEN_PREFIX) &&
    /^[\x21-\x7e]+$/.test(token)
  );
}
