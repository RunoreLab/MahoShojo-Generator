# 应用边界

`apps/` 承载独立运行时与部署单元。G25D 已激活 Next/OpenNext Web，Phase 2.5A 已激活 D1 Gateway，
Phase 2.5C 已激活 Hono API 的 source、manifest、测试和构建边界；Admin 已进入正式业务迁移，采用独立 React + Hono Worker，生产上线仍需单独验收。

长期目标边界如下：

- `web`：已激活的 Next/OpenNext workspace app，独占 Web source、测试、静态资产、环境与 Cloudflare deployment lifecycle；
- `admin`：独立 Worker/BFF 与 React 工作台，原生 D1/R2、Access 验签与逐请求操作授权，writer 默认关闭，独立手动部署，详见 [`admin/README.md`](./admin/README.md)；
- `api`：已激活的 Hono Node workspace app，持有 `24 shared-service / 6 exited / 0 legacy-next`
  的 source、manifest、测试、生成器、容器和原子部署入口，详见 [`api/README.md`](./api/README.md)；
- `d1-gateway`：已激活的 D1 网关 Cloudflare Worker，详见 [`d1-gateway/README.md`](./d1-gateway/README.md)；
- `arena-room`：仅保留为未来可选的独立 Room/Cloudflare adapter 名称；现行 v1 首发是 `apps/api` Hono + Redis，
  不要求创建该应用或使用 Durable Object；
- `desktop` 按 [Desktop Tauri V1 运行时与本地安全边界决策](../docs/decisions/2026-09-30_160000_DesktopTauriV1运行时与本地安全边界决策.md) 运行独立本地客户端，不加载远端主页面、不内嵌服务器运行时，详见 [`desktop/README.md`](./desktop/README.md)。
- `mobile` 使用 Capacitor、React 与 Kotlin 开发 Android 客户端。已完成运行时选型，当前为开发验证包，正式签名和发行尚未就绪。见 [Android 运行时决策](../docs/decisions/2026-12-28_093500_Android客户端采用Capacitor的决策.md)、[`mobile/README.md`](./mobile/README.md) 和 [Android 实施计划](../docs/plans/2026-12-27_233700_Android客户端实施计划.md)。

应用之间不得直接导入彼此内部源码，共享能力应经
`packages/*` 或版本化协议边界提供。仓库根只保留 workspace 编排、统一门禁与跨 runtime route/migration tooling。
