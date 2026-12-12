FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/cli/package.json packages/cli/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
RUN npm ci --ignore-scripts
COPY packages/core packages/core
COPY apps/web apps/web
RUN npm -w @agent-platform/core run build && npm -w @agent-platform/web run build

FROM node:22-bookworm-slim AS dependencies
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/cli/package.json packages/cli/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
RUN npm ci --omit=dev --ignore-scripts --workspace @agent-platform/core

FROM node:22-bookworm-slim
RUN groupadd --system --gid 10001 annex \
 && useradd --system --uid 10001 --gid annex --home-dir /var/lib/annex --no-create-home --shell /usr/sbin/nologin annex \
 && install -d -o annex -g annex -m 0700 /var/lib/annex
COPY --from=dependencies /src/node_modules /opt/annex/node_modules
COPY --from=dependencies /src/package.json /opt/annex/package.json
COPY packages/core/package.json /opt/annex/packages/core/package.json
COPY --from=build /src/packages/core/dist /opt/annex/packages/core/dist
COPY --from=build /src/apps/web/dist /opt/annex/apps/web/dist
COPY docker/image-config.yaml /etc/annex/config.yaml
ENV NODE_ENV=production \
    HOME=/var/lib/annex \
    AGENT_PLATFORM_CONFIG=/etc/annex/config.yaml
USER annex
WORKDIR /var/lib/annex
EXPOSE 4400
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4400/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "/opt/annex/packages/core/dist/main.js"]
