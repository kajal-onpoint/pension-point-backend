# syntax=docker/dockerfile:1.7
# Image for @pp/worker. Build from the repo root:
#   docker build -f infra/docker/worker.Dockerfile -t pp-worker .
# Cloud-agnostic on purpose: staging runs it on Railway, production can run it on a
# MeitY-empanelled cloud or a state data centre unchanged (CLAUDE.md §3).

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@pp/worker
# Self-contained production bundle (own node_modules, workspace deps copied in).
RUN pnpm --filter=@pp/worker deploy --prod --legacy /out

# The PDF processor (Phase 1) will need Chromium + Noto Sans Devanagari; switch the
# runtime base to the Playwright image when that lands.
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
USER node

COPY --from=build --chown=node:node /out /app
CMD ["node", "dist/main.js"]
