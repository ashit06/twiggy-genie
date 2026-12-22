import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev server on 5173 proxies API calls to the Node server on 3000.
// Production: `npm run build` writes dist/, which the server serves.
const api = { target: 'http://localhost:3000', changeOrigin: false };

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': api, '/mcp': api, '/healthz': api, '/readyz': api } },
  build: { outDir: 'dist', emptyOutDir: true },
});
