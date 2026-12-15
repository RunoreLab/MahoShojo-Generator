FROM node:22.24.0-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS dependencies
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.29.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches/ ./patches/
COPY apps/api/package.json ./apps/api/package.json
COPY packages/ai-core/package.json ./packages/ai-core/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/hosted-api/package.json ./packages/hosted-api/package.json
COPY packages/hosted-runtime/package.json ./packages/hosted-runtime/package.json
COPY packages/multiplayer-core/package.json ./packages/multiplayer-core/package.json
COPY packages/web-package/package.json ./packages/web-package/package.json
RUN pnpm install --frozen-lockfile --filter @mahoshojo/api...

FROM dependencies AS builder
COPY . .
RUN pnpm --filter @mahoshojo/api run build:bundle

FROM node:22.24.0-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/apps/api/dist/index.mjs ./index.mjs
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/health/live').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "index.mjs"]
