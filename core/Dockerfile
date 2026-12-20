# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:20.19.6-alpine3.21
ARG PNPM_VERSION=10.30.2
ARG NPM_REGISTRY=https://registry.npmjs.org/
ARG UPDATER_BASE_IMAGE=docker:27-cli

FROM ${NODE_IMAGE} AS pnpm-base

ARG PNPM_VERSION
ARG NPM_REGISTRY

WORKDIR /app

RUN npm config set registry "${NPM_REGISTRY}" \
    && npm install --global "pnpm@${PNPM_VERSION}" \
    && pnpm config set registry "${NPM_REGISTRY}" \
    && pnpm config set store-dir /pnpm/store \
    && pnpm --version

# Dependency installation is isolated from source copies so normal code changes
# keep this expensive layer cached. The store cache also survives lockfile edits.
FROM pnpm-base AS workspace-deps

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY core/package.json ./core/
COPY web/package.json ./web/
COPY packages/session-contract/package.json ./packages/session-contract/

RUN --mount=type=cache,id=qq-farm-pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile

# Web and Core use independent stages. BuildKit can reuse or execute them
# independently instead of rebuilding Web after a Core-only source change.
FROM workspace-deps AS web-builder

COPY web ./web
RUN pnpm -C web build

FROM workspace-deps AS core-builder

COPY packages/session-contract ./packages/session-contract
RUN pnpm -C packages/session-contract build
COPY tools/record-build.cjs tools/host-fingerprint.cjs ./tools/
COPY core ./core
RUN pnpm -C core build:ts \
    && node tools/host-fingerprint.cjs --write core/dist/host-fingerprint

# Production dependencies have their own cached stage and are unaffected by
# application source changes.
FROM pnpm-base AS prod-deps

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY core/package.json ./core/
COPY web/package.json ./web/
COPY packages/session-contract/package.json ./packages/session-contract/

RUN --mount=type=cache,id=qq-farm-pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm -C core install --prod --frozen-lockfile

# ==========================================
# Host runtime: game connection service only.

FROM ${NODE_IMAGE} AS host

WORKDIR /app/core

ENV NODE_ENV=production
ENV TZ=Asia/Shanghai

RUN apk add --no-cache tzdata && \
    cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone && \
    apk del tzdata

COPY --from=prod-deps /app/node_modules ../node_modules/
COPY --from=prod-deps /app/core/node_modules ./node_modules/
COPY --from=prod-deps /app/package.json ../package.json
COPY --from=prod-deps /app/core/package.json ./package.json

COPY --from=core-builder /app/packages/session-contract/package.json ../packages/session-contract/package.json
COPY --from=core-builder /app/packages/session-contract/dist ../packages/session-contract/dist
COPY --from=core-builder /app/core/src/activity-data ./src/activity-data
COPY --from=core-builder /app/core/dist ./dist
COPY --from=core-builder /app/core/src/gameConfig ./src/gameConfig
COPY --from=core-builder /app/core/src/proto ./src/proto
RUN mkdir -p src/utils /app/runtime/session-host-data
COPY --from=core-builder /app/core/src/utils/tsdk.wasm ./src/utils/tsdk.wasm
COPY --from=core-builder /app/core/src/utils/tsdk-wx.wasm ./src/utils/tsdk-wx.wasm

VOLUME ["/app/runtime"]

HEALTHCHECK --interval=5s --timeout=4s --start-period=5s --retries=5 \
    CMD node -e "require('./dist/session/ipc').SessionClient.open('control').then(c => c.close()).catch(() => process.exit(1))"

CMD ["node", "dist/session/host.js"]

# ==========================================
# Updater runtime: pulls images and recreates app/host containers.

FROM ${UPDATER_BASE_IMAGE} AS updater

RUN apk add --no-cache nodejs tzdata \
    && (docker compose version >/dev/null 2>&1 || apk add --no-cache docker-cli-compose)

WORKDIR /app
COPY tools/docker-updater.mjs ./tools/docker-updater.mjs
RUN chmod +x ./tools/docker-updater.mjs

ENTRYPOINT ["node", "/app/tools/docker-updater.mjs"]

# ==========================================
# App runtime: backend + frontend + account workers.

FROM ${NODE_IMAGE} AS app

WORKDIR /app/core

ENV NODE_ENV=production
ENV TZ=Asia/Shanghai

RUN apk add --no-cache tzdata && \
    cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone && \
    apk del tzdata

COPY --from=prod-deps /app/node_modules ../node_modules/
COPY --from=prod-deps /app/core/node_modules ./node_modules/
COPY --from=prod-deps /app/package.json ../package.json
COPY --from=prod-deps /app/core/package.json ./package.json

COPY --from=core-builder /app/packages/session-contract/package.json ../packages/session-contract/package.json
COPY --from=core-builder /app/packages/session-contract/dist ../packages/session-contract/dist
COPY --from=core-builder /app/core/src/activity-data ./src/activity-data
COPY --from=core-builder /app/core/client.js ./client.js
COPY --from=core-builder /app/core/dist ./dist
COPY --from=core-builder /app/core/src/gameConfig ./src/gameConfig
COPY --from=core-builder /app/core/src/proto ./src/proto
RUN mkdir -p src/utils data/logs
COPY --from=core-builder /app/core/src/utils/tsdk.wasm ./src/utils/tsdk.wasm
COPY --from=core-builder /app/core/src/utils/tsdk-wx.wasm ./src/utils/tsdk-wx.wasm
COPY --from=web-builder /app/web/dist ../web/dist

RUN chmod -R 755 data

VOLUME ["/app/core/data"]

EXPOSE 3007

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD wget -q --spider http://localhost:3007/api/game-version || exit 1

CMD ["node", "client.js"]
