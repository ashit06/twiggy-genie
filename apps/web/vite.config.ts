import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev server on 5173 proxies API calls to the Node server on 3000.
// Production: `npm run build` writes dist/, which the server serves.
//
// `vite --mode mock` (npm run dev:mock -w @twiggy/web) swaps the network for an
// in-browser mock that answers every REST route and the chat stream, each
// response validated against @twiggy/contracts. __TWIGGY_MOCK__ is a compile-time
// constant, so in every other mode the mock import is dead code and never
// reaches the bundle (checked by test/bundle.test.ts after a build).
const api = { target: 'http://localhost:3000', changeOrigin: false };

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: { __TWIGGY_MOCK__: JSON.stringify(mode === 'mock') },
  server: { port: 5173, proxy: mode === 'mock' ? undefined : { '/api': api, '/mcp': api, '/healthz': api, '/readyz': api } },
  build: { outDir: 'dist', emptyOutDir: true },
}));
