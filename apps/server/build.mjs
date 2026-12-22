// Bundles the server and the workspace packages (TypeScript source) into
// dist/main.js. Every npm dependency stays external and is loaded from
// node_modules at runtime.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  plugins: [
    {
      name: 'externalise-npm',
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) =>
          args.path.startsWith('@twiggy/') ? undefined : { path: args.path, external: true },
        );
      },
    },
  ],
});
