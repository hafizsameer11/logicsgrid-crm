# One image for web, mcp, worker and migrate; the compose file picks the command.
# Used by docker-compose.yml (VPS + Caddy) and docker-compose.dokploy.yml (Dokploy).
FROM node:22-alpine AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# fetch pnpm at build time so containers don't download it on every start
RUN apk add --no-cache openssl libc6-compat && corepack enable && corepack prepare pnpm@12.29.0 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY apps/mcp/package.json apps/mcp/
COPY apps/worker/package.json apps/worker/
COPY packages/core/package.json packages/core/
COPY packages/core/prisma packages/core/prisma
COPY packages/core/prisma.config.ts packages/core/
COPY packages/core/scripts packages/core/scripts
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm --filter @crm/core exec prisma generate && pnpm --filter @crm/web build

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app /app
# web: node apps/web/.next/standalone/apps/web/server.js is lighter, but `next start` keeps one image simple
EXPOSE 3100 3001
CMD ["pnpm", "--filter", "@crm/web", "start"]
