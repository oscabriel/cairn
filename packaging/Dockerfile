ARG NODE_VERSION=26.14.0
ARG PNPM_VERSION=10.30.3

FROM node:${NODE_VERSION}-bookworm-slim AS base
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:$PATH
ENV CI=true
RUN npm install --global --no-fund --no-audit "pnpm@${PNPM_VERSION}"
WORKDIR /app

FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/cli/package.json apps/cli/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/bridge/package.json packages/bridge/
COPY packages/client-logic/package.json packages/client-logic/
COPY packages/domain/package.json packages/domain/
COPY packages/domain-sqlite/package.json packages/domain-sqlite/
COPY packages/harness/package.json packages/harness/
COPY packages/protocol/package.json packages/protocol/
COPY packages/terminal/package.json packages/terminal/

FROM manifests AS web
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts \
      --filter "@cairn/web..."
COPY apps/web apps/web
COPY packages/domain packages/domain
COPY packages/terminal packages/terminal
RUN pnpm --filter @cairn/web build

FROM manifests AS runtime-deps
RUN apt-get update \
 && apt-get install --yes --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --ignore-scripts \
      --filter "@cairn/server..." --filter "@cairn/cli..."
RUN npm_config_nodedir=/usr/local pnpm --filter @cairn/server rebuild node-pty

FROM base AS brain
ENV NODE_ENV=production \
    CAIRN_DATA_DIR=/data \
    CAIRN_WEB_ROOT=/app/apps/web/dist \
    CAIRN_LISTEN_HOST=0.0.0.0 \
    CAIRN_PORT=3774 \
    CAIRN_AUTH_MODE=token \
    NODE_COMPILE_CACHE=/data/.cache/node \
    HOME=/data
RUN apt-get update \
 && apt-get install --yes --no-install-recommends git ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 cairn \
 && useradd --system --uid 10001 --gid cairn --home-dir /data --shell /usr/sbin/nologin cairn \
 && mkdir -p /data \
 && chown cairn:cairn /data \
 && chmod 0700 /data
COPY --from=runtime-deps /app /app
COPY apps/server/src apps/server/src
COPY apps/cli/src apps/cli/src
COPY packages/bridge/src packages/bridge/src
COPY packages/domain/src packages/domain/src
COPY packages/domain-sqlite/src packages/domain-sqlite/src
COPY packages/harness/src packages/harness/src
COPY packages/protocol/src packages/protocol/src
COPY packages/terminal/src packages/terminal/src
COPY --from=web /app/apps/web/dist apps/web/dist
RUN printf '#!/bin/sh\nexec node /app/apps/cli/src/main.ts "$@"\n' > /usr/local/bin/cairn \
 && chmod 0755 /usr/local/bin/cairn
USER cairn
VOLUME ["/data"]
EXPOSE 3774
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.CAIRN_PORT || '3774') + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/server/src/main.ts"]
