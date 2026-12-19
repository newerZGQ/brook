# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS build

RUN npm install -g pnpm@12.29.0

WORKDIR /app

# Copy the full source tree, but no host node_modules or build outputs
# (see .dockerignore). Dependencies are installed and artifacts built inside
# the image so host architecture and local paths do not leak into the image.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY deploy ./deploy

RUN pnpm install --frozen-lockfile
RUN pnpm build

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    BROOK_APP_DATA=/data \
    BROOK_HOST=0.0.0.0 \
    BROOK_PORT=8787 \
    BROOK_WEB_DIST=/app/apps/web/dist

WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/pnpm-lock.yaml ./pnpm-lock.yaml
COPY --from=build /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=build /app/tsconfig.base.json ./tsconfig.base.json
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps ./apps
COPY --from=build /app/deploy ./deploy

RUN mkdir -p /data && chown -R node:node /data

USER node

EXPOSE 8787

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then((r) => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))"

# Single-process product service: Fastify API, SSE, and the static SPA.
CMD ["node", "apps/server/dist/main.js"]
