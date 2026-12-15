FROM node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS dependencies
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')"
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

FROM node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/apps/api/dist/index.mjs ./index.mjs
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/health/live').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "index.mjs"]
