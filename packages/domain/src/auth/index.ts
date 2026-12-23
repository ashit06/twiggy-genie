// AuthService: sign up, log in, sessions, MCP/eval/internal tokens (LLD 4, 4.1).
// Owner: lane A.
export { createAuthService, MAX_ACTIVE_MCP_TOKENS, type AuthServiceDeps } from './service';
export {
  createPasswordHasher,
  DEFAULT_SCRYPT_PARAMS,
  TEST_SCRYPT_PARAMS,
  type DeriveCost,
  type PasswordHasher,
  type PasswordHasherOptions,
  type ScryptParams,
} from './password';
export { hashToken, looksLikeToken, MAX_TOKEN_LENGTH } from './tokens';
