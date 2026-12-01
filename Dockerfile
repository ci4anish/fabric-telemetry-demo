# syntax=docker/dockerfile:1

# --- deps: install every workspace's dependencies once (cached on the lockfile) ---
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/simulator/package.json packages/simulator/
RUN npm ci --no-audit --no-fund

# --- test: Node 22 and a throwaway Postgres 16 in one container, so that
# `docker compose run --rm test` runs the whole suite and leaves no container running.
# The Postgres image and node:22-alpine share the Alpine release; node needs only musl, libstdc++ and
# libgcc, which the Postgres image already has.
FROM postgres:16-alpine AS test
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
COPY --from=deps /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && node --version
WORKDIR /app
COPY --from=deps /app /app
COPY . .
ENTRYPOINT []
CMD ["sh", "scripts/test-in-container.sh"]

# --- build: compile shared, simulator, api and the web bundle ---
FROM deps AS build
COPY . .
RUN npm run build

# --- prod-deps: drop dev dependencies from the installed tree (offline, no second download) ---
FROM deps AS prod-deps
RUN npm prune --omit=dev --no-audit --no-fund

# --- runtime: production dependencies plus the built api and web (served as static files) ---
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules node_modules
# workspace-local installs (a version that differs from the hoisted one, e.g. @fastify/static 8
# under apps/api while Nest's adapter hoists 10): without them production runs other versions
COPY --from=prod-deps /app/apps/api/node_modules apps/api/node_modules
COPY package.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/drizzle apps/api/drizzle
COPY --from=build /app/apps/web/dist apps/web/dist
ENV WEB_DIST=/app/apps/web/dist PORT=3000
EXPOSE 3000
USER node
CMD ["node", "apps/api/dist/main.js"]
