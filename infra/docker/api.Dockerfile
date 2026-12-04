# syntax=docker/dockerfile:1.7
# Image for @pp/api. Build from the repo root:
#   docker build -f infra/docker/api.Dockerfile -t pp-api .
# Cloud-agnostic on purpose: staging runs it on Railway, production can run it on a
# MeitY-empanelled cloud or a state data centre unchanged (CLAUDE.md §3).

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@pp/api
# Self-contained production bundle (own node_modules, workspace deps copied in).
RUN pnpm --filter=@pp/api deploy --prod --legacy /out

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
USER node

COPY --from=build --chown=node:node /out /app
EXPOSE 4000
CMD ["node", "dist/main.js"]
