# Production image (spec §15.2). One image for the web app and for the tools that run next to it
# (migrations, the daily money jobs, creating the first owner), so they always match the app's version.
#
#   docker compose -f docker-compose.prod.yml build      (deploy/deploy.sh does this for you)
#
# The web server is Next.js "standalone" output; the tools are the TypeScript scripts in scripts/,
# run with tsx, which is why the full node_modules stay in the image.

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/app/.corepack
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# pnpm itself is kept inside the image, so the tools never download it on the server.
RUN corepack install
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build \
 && cp -r .next/static .next/standalone/.next/static \
 && cp -r public .next/standalone/public

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/app/.corepack \
    HOSTNAME=0.0.0.0 PORT=3000 TZ=UTC
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system app && useradd --system --gid app --home /app app
COPY --from=build --chown=app:app /app /app
ARG APP_VERSION=unknown
ENV APP_VERSION=${APP_VERSION}
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fs http://localhost:3000/api/health || exit 1
CMD ["node", "scripts/ops/start-server.mjs"]
