# RestroOS API production image (Express + WebSocket server + worker-independent).
# Build from the repository root:  docker build -t restroos-api .
# Run (with env vars from .env.production.example):  docker run --env-file .env -p 4000:4000 -v restroos-data:/app/apps/api/data restroos-api
#
# The API runs from TypeScript sources through tsx (the same entry point as `npm run start`), so the
# workspace dependencies (@restro/shared) resolve without a separate compile step.

FROM node:22-bookworm-slim AS base

ENV NODE_ENV=production \
    PORT=4000 \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false

WORKDIR /app

# Install workspace dependencies first so Docker can cache this layer when only source code changes.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit

# Application source (web sources are not needed to run the API).
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api

# Writable location for local uploads (and PGlite data when explicitly allowed) for the non-root user.
RUN mkdir -p apps/api/data/uploads && chown -R node:node apps/api/data

USER node
EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "run", "start", "--workspace", "@restro/api"]
