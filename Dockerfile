# Twiggy Genie: one Node service (API, MCP, Genie chat and the built web app).
#
#   docker build -t twiggy-genie .
#   docker run --rm -e DATABASE_URL=... twiggy-genie node apps/server/dist/release/migrate.js
#   docker run --rm -e DATABASE_URL=... twiggy-genie node apps/server/dist/release/seed.js
#   docker run --rm -p 3000:3000 -e DATABASE_URL=... twiggy-genie
#
# The release scripts are safe to run on every deploy: migrations are tracked
# by drizzle and the seed upserts by id.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---- build: install everything, build web and server, bundle release scripts
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY . .
# No package needs an install script to build: esbuild and rollup load their
# platform binaries from optional dependencies, and the embedded Postgres
# binaries are only for local tests.
RUN npm ci --ignore-scripts --no-audit --no-fund
RUN npm run build
# migrate and seed as plain JS, so the runtime image needs no TypeScript runner.
# Workspace packages are bundled in; npm packages stay external.
RUN node_modules/.bin/esbuild packages/db/src/cli/migrate.ts packages/db/src/cli/seed.ts \
      --bundle --platform=node --format=esm --target=node22 \
      --outdir=apps/server/dist/release \
      --external:pg --external:drizzle-orm --external:@electric-sql/pglite --external:zod
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

# ---- runtime: production dependencies, built output, migrations and dataset
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    TWIGGY_ROOT=/app
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/packages/db/drizzle ./packages/db/drizzle
COPY --from=build /app/data ./data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/server/dist/main.js"]
