import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseStageSeconds, type StageSeconds } from '@twiggy/contracts';
import { repoRoot } from '@twiggy/db';

// Environment (LLD 10). Read once at boot; everything else receives AppConfig.

export interface LlmConfig {
  provider: string | null;
  model: string | null;
  apiKey: string | null;
}

export interface AppConfig {
  port: number;
  host: string;
  publicBaseUrl: string;
  /** Postgres URL; null in local PGlite mode. */
  databaseUrl: string | null;
  /** No-database local mode: PGlite, migrated and seeded at boot. */
  local: boolean;
  /** PGlite data directory for local mode; null means in memory. */
  pgliteDir: string | null;
  /** 'real' (default): domain services on the database. 'fake': in-memory fakes for tests and UI work. */
  services: 'fake' | 'real';
  evalTokenEnabled: boolean;
  /** Request our own public URL so a free host does not put the server to sleep. */
  keepAwake: boolean;
  stageSeconds: StageSeconds;
  llm: LlmConfig;
  llmFallback: LlmConfig;
  /** Built web app to serve, if present. */
  webDist: string | null;
}

const str = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

export function loadConfig(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv): AppConfig {
  const local = argv.includes('--local') || env.LOCAL_DB === 'pglite';
  const databaseUrl = str(env.DATABASE_URL);
  if (!local && !databaseUrl) {
    throw new Error('DATABASE_URL is not set. Use `npm run start:local` for a no-database local run on PGlite.');
  }
  const port = Number(env.PORT ?? 3000);
  let webDist: string | null = str(env.WEB_DIST);
  if (!webDist) {
    try {
      const guess = join(repoRoot(), 'apps', 'web', 'dist');
      webDist = existsSync(join(guess, 'index.html')) ? guess : null;
    } catch {
      webDist = null;
    }
  }
  const servicesRaw = str(env.SERVICES)?.toLowerCase() ?? 'real';
  if (servicesRaw !== 'real' && servicesRaw !== 'fake') {
    throw new Error(`SERVICES must be "real" (default) or "fake", not "${servicesRaw.slice(0, 20)}".`);
  }
  const services: 'real' | 'fake' = servicesRaw;
  return {
    port,
    host: str(env.HOST) ?? '0.0.0.0',
    // Render sets RENDER_EXTERNAL_URL (H.md 5); an explicit PUBLIC_BASE_URL wins.
    publicBaseUrl: str(env.PUBLIC_BASE_URL) ?? str(env.RENDER_EXTERNAL_URL) ?? `http://localhost:${port}`,
    databaseUrl: local ? null : databaseUrl,
    local,
    pgliteDir: str(env.PGLITE_DIR),
    services,
    evalTokenEnabled: env.EVAL_TOKEN_ENABLED !== 'false',
    keepAwake: env.KEEP_AWAKE === 'true',
    stageSeconds: parseStageSeconds(env.SIM_STAGE_SECONDS),
    llm: { provider: str(env.LLM_PROVIDER), model: str(env.LLM_MODEL), apiKey: str(env.LLM_API_KEY) },
    llmFallback: {
      provider: str(env.LLM_FALLBACK_PROVIDER),
      model: str(env.LLM_FALLBACK_MODEL),
      apiKey: str(env.LLM_FALLBACK_API_KEY),
    },
    webDist,
  };
}

/** Config for tests: local mode, fake services unless `over.services` says real, no web app. */
export function testConfig(over: Partial<AppConfig> = {}): AppConfig {
  return { ...loadConfig({ PORT: '0', SERVICES: 'fake' }, ['--local']), webDist: null, ...over };
}
