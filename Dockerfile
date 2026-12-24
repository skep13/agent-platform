FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS node-base

# What this stage makes is JavaScript, the same for every processor, so it runs on the builder's own.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/cli/package.json packages/cli/
COPY packages/registry/package.json packages/registry/
COPY packages/router/package.json packages/router/
COPY packages/agents/package.json packages/agents/
COPY packages/provider-anthropic/package.json packages/provider-anthropic/
COPY packages/provider-google/package.json packages/provider-google/
COPY packages/provider-bedrock/package.json packages/provider-bedrock/
COPY packages/provider-foundry/package.json packages/provider-foundry/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
COPY apps/mobile/package.json apps/mobile/
RUN npm ci --ignore-scripts
COPY packages/core packages/core
COPY packages/registry packages/registry
COPY packages/router packages/router
COPY packages/agents packages/agents
COPY packages/provider-anthropic packages/provider-anthropic
COPY packages/provider-google packages/provider-google
COPY packages/provider-bedrock packages/provider-bedrock
COPY packages/provider-foundry packages/provider-foundry
RUN npm -w @agent-platform/registry run build && npm -w @agent-platform/router run build && npm -w @agent-platform/agents run build
RUN npm -w @agent-platform/provider-google run build && npm -w @agent-platform/provider-anthropic run build && npm -w @agent-platform/provider-bedrock run build && npm -w @agent-platform/provider-foundry run build
COPY apps/web apps/web
COPY brand brand
RUN npm -w @agent-platform/core run build && npm -w @agent-platform/web run build

FROM node-base AS dependencies
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/cli/package.json packages/cli/
COPY packages/registry/package.json packages/registry/
COPY packages/router/package.json packages/router/
COPY packages/agents/package.json packages/agents/
COPY packages/provider-anthropic/package.json packages/provider-anthropic/
COPY packages/provider-google/package.json packages/provider-google/
COPY packages/provider-bedrock/package.json packages/provider-bedrock/
COPY packages/provider-foundry/package.json packages/provider-foundry/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
COPY apps/mobile/package.json apps/mobile/
RUN npm ci --omit=dev --ignore-scripts --workspace @agent-platform/core --workspace @agent-platform/provider-anthropic --workspace @agent-platform/provider-google --workspace @agent-platform/provider-bedrock --workspace @agent-platform/provider-foundry

FROM node-base
RUN groupadd --system --gid 10001 annex \
 && useradd --system --uid 10001 --gid annex --home-dir /var/lib/annex --no-create-home --shell /usr/sbin/nologin annex \
 && install -d -o annex -g annex -m 0700 /var/lib/annex
COPY --from=dependencies /src/node_modules /opt/annex/node_modules
COPY --from=dependencies /src/package.json /opt/annex/package.json
COPY packages/core/package.json /opt/annex/packages/core/package.json
COPY --from=build /src/packages/core/dist /opt/annex/packages/core/dist
COPY packages/registry/package.json /opt/annex/packages/registry/package.json
COPY --from=build /src/packages/registry/dist /opt/annex/packages/registry/dist
COPY packages/router/package.json /opt/annex/packages/router/package.json
COPY --from=build /src/packages/router/dist /opt/annex/packages/router/dist
COPY packages/agents/package.json /opt/annex/packages/agents/package.json
COPY --from=build /src/packages/agents/dist /opt/annex/packages/agents/dist
COPY packages/provider-anthropic/package.json /opt/annex/packages/provider-anthropic/package.json
COPY --from=build /src/packages/provider-anthropic/dist /opt/annex/packages/provider-anthropic/dist
COPY packages/provider-google/package.json /opt/annex/packages/provider-google/package.json
COPY --from=build /src/packages/provider-google/dist /opt/annex/packages/provider-google/dist
COPY packages/provider-bedrock/package.json /opt/annex/packages/provider-bedrock/package.json
COPY --from=build /src/packages/provider-bedrock/dist /opt/annex/packages/provider-bedrock/dist
COPY packages/provider-foundry/package.json /opt/annex/packages/provider-foundry/package.json
COPY --from=build /src/packages/provider-foundry/dist /opt/annex/packages/provider-foundry/dist
COPY --from=build /src/apps/web/dist /opt/annex/apps/web/dist
COPY skill-store /opt/annex/skill-store
COPY docker/image-config.yaml /etc/annex/config.yaml
ENV NODE_ENV=production \
    ANNEX_HEALTH_PORT=4400 \
    HOME=/var/lib/annex \
    AGENT_PLATFORM_CONFIG=/etc/annex/config.yaml
USER annex
WORKDIR /var/lib/annex
EXPOSE 4400
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.ANNEX_HEALTH_PORT + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "/opt/annex/packages/core/dist/main.js"]
