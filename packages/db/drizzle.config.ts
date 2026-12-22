import { defineConfig } from 'drizzle-kit';

// `npm run db:generate` writes SQL migrations from src/schema.ts. No database needed.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
});
