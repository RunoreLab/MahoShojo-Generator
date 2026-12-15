# `@mahoshojo/desktop`

MahoShojo Generator 的本地桌面客户端 runtime。它是独立 app，不是远端网站壳；产品页面、主题与业务能力按共享 package 与 Web 共源，而非直接 import `apps/web`。

当前阶段（2026-10-04）：**D1 执行核、D1.5、D2.0–D2.2、D2.3a/b/c 的存储/归档桥、D2.5a/D2.5b 的共源壳与路由接线、D2.3d 的归档产品 UI，以及 D3.0 首页与离线百科已落地**。首页复用 `@mahoshojo/ui-web/home` 的共源切片，展示已交付的问卷、百科、本地库与设置入口；`/encyclopedia` 与 `/encyclopedia/$slug` 复用共源百科视图，离线可读全部 52 篇产品文档；`/local-library` 提供整库导出与导入，D0 的运行时自述与 Provider 面板移入 `/settings`。`/details` 已接入 D3.1b/c 默认问卷、Direct 生成、草稿恢复与本地保存；真实 Provider 和 Tauri 完整旅程仍待验收。

仍然开放、不记为 PASS 的门禁：`<input type="file">` 在真实 Tauri WebView 中打开原生文件对话框；D2.3 的真实 WebView 内存/响应性与 raw IPC 4 MiB 吞吐/回退；D2.5b 的返回/前进手感与原生窗口关闭（全部路由证据来自 jsdom）；D1 真实 Provider 端点与取消/流。D2.4 整库备份与重启恢复已接入 `/local-library`，并有一次 Explorer 取消、恢复、导入与重启闭环实测；磁盘失败注入、大库性能基线与断电耐久性仍开放。D3.2a 已在 `/local-library` 接入共源本地数据卡列表、详情与回收站（软删/恢复/彻底删除）；D3.2b 已在 `/character-manager` 接入角色/情景卡的本地编辑与单个 JSON 导入（共源字段编辑器），编辑草稿只在页面内存中。

- **D0** skeleton、安全边界与 CI 接线；
- **D0.5** 持久 secret 接入操作系统凭据存储；
- **D1** Direct AI 最薄纵切：Rust 持有出站 HTTP，`Channel<AiStreamEvent>` 流式，`requestId` +
  取消注册表 + exactly-once 终态。**退出门禁尚未闭合**，真实 Provider 端点仍待实测
  （见下方「已知边界」）；
- **D1.5** 内容摘要语义下沉：`canonicalization` / 摘要 / ID 派生的唯一权威实现在
  `@mahoshojo/local-library/digest`，V1 逐字节输出由 golden fixture 冻结；
- **D2.0** 本地库本地卡存储：SQLite `local_card`、keyset 分页、业务级 IPC 与
  `CardRepository` adapter；
- **D2.1** Web Package ZIP blob 持久化：内容寻址 `blob` 表、`local_web_package` 与真实外键
  引用表、原子写入与去重自愈、业务级 IPC 与 `WebPackageRepository` adapter；
- **D2.2a** 并发地基：`LocalLibrary` 单一 managed state、维护窗口、数据目录单实例锁；
- **D2.2b** 完整性审计：六个分桶的只读报告（缺失、摘要/长度不符、无引用 metadata、孤儿文件、
  记录缺引用、外键违规），`audit_local_library` command 与渲染层分组；
- **D2.2c** 孤儿 GC：`collect_local_garbage`，只回收无引用 blob，先删 metadata 后删文件。
- **D2.3a/b/c** portable V2、共享打包/预检导入、Desktop raw 导出与导入桥已落地；真实 WebView 内存/响应性、raw IPC 吞吐/回退门禁仍开放。
- **D2.3d** 双端归档 UI 已接线：`/local-library` 复用 `@mahoshojo/ui-web/local-archive`，Web 用浏览器 adapter、Desktop 用现有窄桥。导出成功只以 native 最终确认判成功；`<input type="file">` 的真机行为待验。
- **D2.5a/D2.5b** 共源基座与路由接线已落地：`packages/ui-web` 提供主题/导航/能力状态/壳/归档视图；Desktop 用 `@tanstack/react-router` + hash history 的三条 code-based 路由。共享边界门禁（`MONO-005-SHARED-UI-RUNTIME` 等）已生效。
- **D2.5c** 审查收口：归档 begin/append 已移出主线程；共享归档操作互斥，Desktop 在途导航/关闭保护已接线。真机证据仍待回传，见下方验收步骤；不宣称 D2.3 / D2.5 完全 PASS。
- **D2.4a/b** 一致性整库备份、恢复前备份与启动前 journal 重放已交付；旧代际保留，失败拒绝打开混合状态。Explorer 实机已完成一次取消、恢复、恢复后导入与重启闭环，未测磁盘空间/写入失败、大库性能及断电；详见 D2.4 runbook。
- **D3.0** 首页与离线百科已落地：产品内容权威在仓库根 `content/`，由
  `scripts/generate-encyclopedia-content.mjs` 在各宿主 dev/build 前生成到静态服务根，副本由 Git 忽略（Desktop 走 Tauri
  `frontendDist`，不需要新增 native 权限）；共源 Markdown 渲染层的 heading id 是显式 opt-in，
  站外媒体缺省全部拒绝，外链缺少 opener 时不可执行。能力快照以共源导航与真实交付路由为准，Web 功能清单留在 Web；旧 PVP `/battle`、`/arena` 已取消 Desktop 迁移，Web `/battle`、`/arena` 与历史保留；`/pvp` 卡牌对决按 2026-10-04 退休规格移除。断网打包冷启动、dev 环境主题/键盘/IME/DPI，以及原生测试库 renderer Network、减少动态效果模拟、KaTeX 和锚点已有实测；native 出站全旅程仍待验，真机整体门禁开放，见
  [首页与离线百科验收](../../docs/runbooks/2026-10-03_163000_Desktop首页与离线百科验收.md)。
- **D3.1a** 共源生成核、Web Hosted 回用与 Desktop Direct 调用模块已落地；修复完整请求 DTO、模型回传与启动取消接线。D3.1b/c 已接入 `/details`，共用问卷面板和角色正文，支持默认 16 题问卷、Direct 生成/取消、显式恢复草稿与 unsigned 本地保存；既有真机门禁保留。
- **D5.0a-1/2** AI 配置共源契约已收口：`@mahoshojo/ai-core/provider-catalog` 把服务器策略项 `system`
  拆为 `SYSTEM_PROVIDER_OPTION`，项目预设归入 `AI_PROVIDER_PRESETS` 并按 `endpointKind`
  标注端点归属（`provider-public` 可作 Direct 候选，`project-forward` 的项目转发端点只能走
  服务器 BYOK）；Direct 能力由显式 `direct` 核验声明给出——单协议端点 preset 级声明、
  OpenCode 等多协议端点逐模型标注，缺省 `unverified` fail-closed，不从 provider `type`
  推导（OpenCode 核验证据按 (preset, model) 归属各自维护，同名模型不跨端点继承）；
  `describeAiPresetDirectWire`/`describeAiPresetModelDirectWire` 给出端点侧核验结论，
  `describeAiPresetDirectSupport`/`describeAiPresetModelDirectSupport`/
  `listDirectCapableAiPresets` 再叠加调用方注入的宿主已实现 adapter 集给出最终支持度——
  ai-core 不镜像 Rust native 实现状态，`AI_PROVIDER_CATALOG` 保持旧选择器/wire
  形状不变（legacy wire 由 fixture 冻结）。`@mahoshojo/ai-core/ai-connections`
  把 `DirectProviderProfileV1` 投影为 display-only 的 `AiConnectionListItem`——
  不含 headers/defaults/transport，持久化权威始终是完整 Profile；端点相同不会把
  自定义连接认领为预设（不提供端点到预设的匹配 API）。
- **D5.0b** Web 选择器已共源到 `@mahoshojo/ui-web/ai-provider` 并由 Web 薄封装回用；
  Desktop 侧 `features/ai-config` 落地统一配置层：overlay（执行位置偏好
  `executionPreference` 与客户端连接 `clientConnectionId` 正交、隐藏预设、按
  `profileId → modelId` 嵌套的生成覆盖，fail-closed 持久化到 localStorage）+
  Profile 列表/凭据存在性的单一 store，设置页 `AiConnectionsPanel` 与 `/details`
  生成入口消费同一份 `resolveDesktopAiTarget` 结果。预设只作复制模板；
  悬空连接保留 ID 交由解析层诊断、不静默 fallback；凭据更新走 staged
  secretRef 事务，Profile 落盘失败不会让旧配置静默换用新 Key。
  `DESKTOP_DIRECT_ADAPTERS = { openai-compatible }` 是宿主执行能力注入点，
  编辑器可表达能力由独立的 `DESKTOP_EDITABLE_PROFILE_ADAPTERS` 决定。
- **2026-10-19 预设端点修订**：`AiDirectWireEvidence.baseUrl` 允许已核验 Direct wire 与
  `baseUrl` 分属同一供应商的不同协议面；`google-cloudflare` 迁移为 Google 官方端点
  （Hosted 走 Gemini 原生 `…/v1beta`，客户端 Direct 走官方 OpenAI-compat `…/v1beta/openai`），
  客户端供应商下拉只展示当前执行位置可用的预设——`mystery` 等仅服务器 BYOK 项不再占位，
  共享目录与服务器 BYOK 兼容不变。

## 权威边界

- 产品决策：[Desktop 产品架构与 Web 共源决策](../../docs/decisions/2026-10-02_184000_Desktop产品架构与Web共源决策.md)
- 整体架构：[Desktop 产品架构与共享边界](../../docs/architecture/2026-10-02_184000_Desktop产品架构与共享边界.md)
- 产品规格：[Desktop 产品一致性与本地优先规格](../../docs/specs/2026-10-02_184000_Desktop产品一致性与本地优先规格.md)

目标是熟悉的首页、问卷、角色管理与百科，而不是扩建当前调试面板。2026-10-03 维护者已取消旧 PVP `/battle`、`/arena` 的 Desktop 迁移，Web `/battle`、`/arena` 与历史保留；`/pvp` 卡牌对决按 2026-10-04 退休规格移除。Desktop 默认本地保存与 Direct，线上能力按需接入；首期不新增数据卡签名或手动申请按钮。未来自动签名需独立可信协议，设置默认关闭；updater 签名要求不变。

- 决策：[Desktop Tauri V1 运行时与本地安全边界决策](../../docs/decisions/2026-09-30_160000_DesktopTauriV1运行时与本地安全边界决策.md)
- 规格：[Desktop 客户端实施规格](../../docs/specs/2026-09-30_160000_Desktop客户端实施规格.md)
- 计划：[Desktop 客户端阶段实施计划](../../docs/plans/2026-09-30_160100_Desktop客户端阶段实施计划.md)

## 结构

```text
apps/desktop/
├─ index.html
├─ vite.config.ts
├─ public/            # 生成物：百科正文与首页品牌资源（权威在仓库根 content/）
├─ src/
│  ├─ app/            # 共源产品壳、首页、百科、本地库归档与设置路由
│  ├─ platform/       # 渲染层与 Rust 之间的窄桥
│  └─ styles/
└─ src-tauri/
   ├─ Cargo.toml
   ├─ build.rs
   ├─ tauri.conf.json
   ├─ capabilities/main-ui.json
   └─ src/
```

## 图标来源

`src-tauri/icons/` 下的四个资产由站点现成品牌资产生成，**不引入新的美术资源**：

```bash
pnpm exec tauri icon ../web/public/favicon.svg
```

只保留 Windows 与 NSIS 首发所需的 `32x32.png`、`128x128.png`、`128x128@2x.png` 与
`icon.ico`。macOS `icon.icns`、Windows Store `Square*Logo.png` 与 Android/iOS 图标在
进入对应发行阶段时用同一条命令重新生成，不预先提交。

## 本地开发

```bash
pnpm install
pnpm --filter @mahoshojo/desktop run dev:tauri
```

`dev:tauri` 会同时启动 Vite（`http://localhost:1420`）与 Tauri 窗口。

前端单独调试：

```bash
pnpm --filter @mahoshojo/desktop run dev
```

## 打包与版本

本 app 的版本号是 Desktop 独立序列的**唯一权威来源**（`apps/desktop/package.json`
的 `version`）；`tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 三处派生版本由
`scripts/sync-desktop-version.mjs` 同步，`pnpm run check:desktop-version` 校验
（已并入 `workspace:checks`）。修改版本号时先改 package.json 再运行
`pnpm run sync:desktop-version`，不要单独手改派生文件。

```bash
# 产出 Windows NSIS 安装包（需通过环境变量提供 Tauri 更新签名密钥与口令）
pnpm build:desktop
# 产物：apps/desktop/src-tauri/target/release/bundle/nsis/*.exe 及 .sig
```

安装包为按当前用户安装的 NSIS（无需管理员），界面语言简体中文/英文随系统，
WebView2 缺失时在线下载引导。内部跨设备验收清单与升级/数据红线见
[Desktop 安装包构建与内部验收](../../docs/runbooks/2026-10-19_201500_Desktop安装包构建与内部验收.md)；
内部打包使用 `.github/workflows/desktop-package.yml`，通过临时配置关闭签名产物，
无需发布密钥；正式签名候选使用 `desktop-release-candidate.yml`。两者均仅手动触发，普通 push 不打包，
也不会自动创建 GitHub Release。具体密钥管理、候选整理与手动发布步骤见
[Desktop 正式版候选与发布](../../docs/runbooks/2026-10-26_220000_Desktop正式版候选与发布.md)。

正式构建会生成并打包 JS / Windows Rust 第三方许可清单，可在设置页离线查看。
0.1.0 起“设置 → 高级”提供手动签名更新；Beta 首次升级仍需手动下载安装包。

## 类型检查口径

Desktop 通过 workspace 的 source export 直接编译 `@mahoshojo/*` 的源码，因此
`tsconfig.json` 刻意与其它 workspace 保持同一组 `strict` 选项。这里**不**额外启用
`noUncheckedIndexedAccess`：那会让本 app 的类型检查替 `packages/contracts` 等包报错
（例如 `json-value.ts` 的深度守卫），属于跨包的独立决策，不该由一个新 app 单方面引入。
真要收紧应当全仓一起决定。

## 门禁

| 命令 | 覆盖 |
| --- | --- |
| `pnpm --filter @mahoshojo/desktop run build` | 前端类型检查 + Vite 产物（**不含** Rust 编译或打包） |
| `pnpm --filter @mahoshojo/desktop run test` | 渲染层与结构门禁 |
| `pnpm --filter @mahoshojo/desktop run lint` | 渲染层 lint |
| `pnpm --filter @mahoshojo/desktop run check:rust` | `cargo fmt` / `clippy` / `test` |

Rust 门禁同时由 `.github/workflows/desktop-ci.yml` 执行。`build` 脚本刻意不含 `tauri build`：
`workspace:build` 会遍历所有 app，而仓库主 CI runner 没有 Rust 工具链与 webkit 系统依赖。

## 安全边界现状

- `app.security.csp` 显式配置：仅 `'self'` 与必要的 `ipc:`；`script-src` 无 `unsafe-inline`
  与 `unsafe-eval`；`frame-src 'none'` 从结构上禁止主 UI 内出现任何 iframe。
- `withGlobalTauri: false`。
- capability 只有 `main-ui` 一个，使用 `webviews` 粒度而非 `windows`。
- Web Package 渲染面是独立零 capability webview（`webpkg-<id>`，不匹配任何 capability）：
  资源只经 `maho-webpkg://` 只读协议从内存暂存提供，label 与 URL 中 instance 双向钉定使
  `main-ui`、foreign instance 与非法路径一律 404；窗口 incognito，浏览器权限、新窗、
  下载默认全拒，顶层导航只放行本 instance 中声明为 `text/html` 的资源（CSP
  `sandbox` 是响应级 policy，非 HTML 的可执行 Document 一旦成为顶层 Document 会丢
  opaque origin）。staging 按 ≤4 MiB 块投递，资源支持
  `Range` 分段读取（206 + 单帧截断）。暂存是纯内存的——字节唯一持久形态是 blob
  store；staging 会话 300 秒 TTL 到点回收、窗口 Destroyed 即回收。真实 webview 的
  隔离验收属运行期实机门禁，设置页诊断面板是人工验收入口。
- 自有 command 全部经 `build.rs` 的 `AppManifest::commands` 纳入 ACL，`main-ui` 逐一持有 `allow-*`；`generate_handler!`、AppManifest 与 capability 三方一致由仓库结构门禁钉住，新 command 漏登记会变红。
- core 只保留逐项核对过的最小显式权限：`core:event:allow-listen` / `allow-unlisten`（`onCloseRequested` 监听注册与释放）与 `core:window:allow-destroy`（空闲放行后销毁窗口），不回退 `core:default`；归档在途先 `preventDefault()`。监听注册完成前禁用归档操作，失败明确报错；异步晚到的监听也会释放。
- **未引入任何 Tauri 插件**，因此 renderer 不存在 shell、文件系统、SQL 或 HTTP 通用能力。
- Vite `envPrefix` 只保留 `TAURI_ENV_*`，不暴露 `VITE_`。
- Rust 侧的出站 HTTP 只服务于 Direct AI：endpoint 与 header 只能来自已保存 Profile 的窄投影，
  项目自有域名被拒绝，重定向缺省关闭，`no_proxy`。
- SQLite 只有业务级读写：没有 `query` / `readFile` / `writeFile` 形态的通用 command，
  所有落盘路径、文件名与 SQL 选择器都由 Rust 产生。

## Provider Profile 与 Direct AI

当前阶段（D1）可用的最小面板支持：保存 Profile、查看已保存列表与凭据是否存在、跑一次生成测试。

```text
Profile 草稿
  -> 客户端用 DirectProviderProfileV1Schema 校验
  -> 派生 secret 引用 provider:<id>:api-key
  -> 先写凭据（操作系统凭据存储）
  -> 让 native 独立解析窄投影并回显
  -> 两侧一致才落盘完整 Profile（SQLite）
```

顺序不可反：先凭据后 Profile，反过来的话崩溃会留下"引用存在但取不到值"的 Profile。
删除时反过来——先 Profile 再凭据，因为保留孤儿凭据不会让任何执行路径误用已删除的配置。

明文 API Key 只在录入那一刻存在于输入框与保存调用中，保存后立即从组件状态清除，且本页
**没有任何读回凭据的入口**（`hasProviderSecret` 只返回布尔值）。

D5.0a 起，预设/连接语义在 `@mahoshojo/ai-core`：`provider-catalog` 区分服务器策略项
`system`（`SYSTEM_PROVIDER_OPTION`，不可直连）与项目预设集合 `AI_PROVIDER_PRESETS`，
`ai-connections` 把 Profile 投影为 display-only 的自定义连接列表项。D5.0b 起设置页
由 `AiConnectionsPanel`（统一 `DesktopAiConfigStore`）承载预设隐藏/恢复/复制与自定义
连接 CRUD，D1 的 `ProviderProfilesPanel` 调试面板已移除。

已知边界：

- `thinking` 按 Native 可信预设和模型能力映射。ChatGPT 订阅按当前连接返回的模型档位校验，自定义连接不猜测推理能力。跟随默认时省略推理字段；
- `anthropic` / `google` adapter 显式拒绝，不会按 OpenAI 语义静默发起请求；
- 真实 Ollama / LM Studio / 公网端点尚未实测，端到端证据来自进程内自建的
  OpenAI-compatible SSE 服务（含"取消真正中止上游 body"的断连观测）。这是 D1 退出门禁
  唯一未闭合的一条，且只能由人在真实 Provider 上确认。

### 本机 AI 发现与会话启动（LOCAL-1 / LOCAL-2 首片）

设置页可显式检查 Ollama / LM Studio、选择模型并保存连接。Windows 官方已安装 Ollama CLI
另提供“为本次使用启动 Ollama”：不安装软件或下载模型，仅开放本机接口；已有服务只接入，
由生成器启动的服务可显式停止，或在退出生成器时清理。关闭设置不停止已就绪服务。
未识别的安装、LM Studio 与其他平台继续提供手动指引。

实现边界见 [DESK-035](../../docs/specs/2026-09-30_160000_Desktop客户端实施规格.md#desk-035-本次会话启动已安装-ollamalocal-2-首片)。
合成进程与 HTTP / DOM 自动化不代表真实 Windows 系统信任、安装更新、Job / GPU 子进程和
GUI 关闭旅程已验收；整体 LOCAL-2 和后继安装/下载引导仍未完成。

### ChatGPT 订阅（Windows）

在「设置 → AI 连接 → ChatGPT 订阅」打开系统浏览器授权，返回后选择「使用此连接」和模型。符合条件的账户使用其 ChatGPT 用量，生成请求由桌面端直接发送至 OpenAI。可从连接栏管理用量、刷新账户模型目录或断开连接。

已有客户端文本生成共用该目标。茶会开启自动摘要时需确认额外订阅用量，授权仅用于当前本机茶会与连接。凭据由 Native 使用 Windows 用户 DPAPI 加密保存，模型选择使用本地 AI 偏好 v6。使用 v6 偏好的旧版客户端会报告配置版本不兼容。

执行与权限约束见 [DESK-030d / DESK-040](../../docs/specs/2026-09-30_160000_Desktop客户端实施规格.md)。

## 本地库（D2.0 / D2.1 / D2.2a）

### 并发模型（D2.2a）

一次 Web 包保存跨**三个**资源：blob 文件系统、blob metadata、包记录与引用行的事务。因此并发
控制分三层，各管一件事，互不替代：

```text
跨进程  数据目录 advisory lock（fs4）    同一数据目录只允许一个 Desktop 进程
跨操作  MaintenanceGate                  维护独占；窗口内写入被拒而不是排队
进程内  Mutex<Connection>（一条）          单次数据库往返的原子性
```

**四个 store 共用一条连接，且只经由一个 managed state（`LocalLibrary`）到达。** 这不只是为了
GC：`save_web_package` 此前先写 blob（释放 blob 锁）再进包事务（取另一把锁），两步之间没有
任何互斥——一条观察路径落在那里就会看到一个"有 metadata、无引用"的 blob，而那正是 GC 的
回收候选。合并成一条连接之后，这个窗口才真正关闭。

单实例用**数据目录**锁而不是 `tauri-plugin-single-instance`：后者按 app id 判定，而 dev 构建
与另一个构建可以有不同 app id 却指向同一个 `app_data_dir`——那正是要防的情况。锁是 OS 持有的
advisory lock，随进程死亡自动释放；锁文件在释放后**仍然存在**，否则第二个进程会新建一把锁、
两个进程各拿一把。锁必须在打开数据库**之前**获取，且句柄被 manage 出 `setup`。

维护窗口内的写入被**拒绝**（`maintenance-busy`）而不是排队。排队同样满足"不观察到中间态"，
但会把 UI 挂起在一个无法解释的等待上；拒绝让 UI 可以立刻提示"本地库正在维护，请稍后重试"。
渲染层用 `isRetryableLocalLibraryError` 判定该 code 是唯一"原样重试就会成功"的类别。

读取路径刻意**不**取许可：GC 只回收无引用 blob，而读取只触达被引用的 blob，因此维护期间读到的
仍是一致状态。要求读也受限只会让用户在备份时无法翻看本地库。

### 存储

`library.sqlite` 里目前有四张表，共享同一份 PRAGMA 与 migration journal（当前 `user_version` 为 4）：

- `provider_profile`（D1）：opaque JSON 文档；
- `local_card`（D2.0）：opaque `document` + `card_type` / `updated_at` / `deleted_at` /
  `content_digest` 四个索引列；
- `blob`（D2.1）：内容寻址的字节，`<data_root>/blobs/<64hex>`（无扩展名，路径只由 `blob_path()`
  决定）与 metadata 一一对应；
- `local_web_package`（D2.1）+ `web_package_archive_ref`：Web 包记录与它的 blob 引用，两条
  **真实外键**分别指向 `local_web_package(id)` 与 `blob(digest)`。

blob 的物理布局是 adapter 内部细节，对外契约与 portable archive 都不依赖它。写入顺序是同目录
临时文件 → flush → 原子 rename → metadata：因此崩溃后**可能**留下无引用 blob（孤儿，允许存在），
但**不会**出现"记录在、文件不在"。已存在且校验通过的 blob 视为成功（去重）；已存在但损坏且本次
持有正确字节时自愈覆盖并返回 `repaired`——这个状态必须透传到 UI，否则存储损坏对用户不可见。
读取时损坏且无正确内容则 fail closed。

### 两种摘要不是一回事

Web 包记录里的 `contentDigest`（= `ref.digest`）是 **manifest** 的摘要，构成领域身份——包 id 由它
派生，派生规则由 `@mahoshojo/local-library` 的 `deriveLocalWebPackageId` 单点实现、Web 与 Desktop
共用，并由记录契约强制。归档 blob 的摘要是**归档字节自身**的摘要，只充当存储地址与完整性校验。
ZIP 除 manifest 外还含文件，两者必然不同，**不要**加"两者必须相等"的校验（`DESK-063`）。归档字节
是否真的属于这条记录，由 TypeScript 侧 `unpackWebPackageZip` 解包后核对；native 不重建 ZIP 与
manifest 的规范化逻辑，也**不在 SQL 里重算 id 派生**——只加 `ref_digest UNIQUE` 作为存储约束。

记录自称的 `archiveByteLength` 会被 native 与实际字节数比对，不一致直接拒绝。

### 读档以 manifest 摘要为键

`readArchive(contentDigest)` 按 **manifest 摘要**查询，而不是按包 id：共享端口与 Web 的 IndexedDB
adapter 都以摘要为键，而摘要不是 `wp_…` 形式的 id。native 经 `local_web_package` →
`web_package_archive_ref` 两跳解析。把参数当包 id 用会让每次读档都落空，表现为"包打不开"——
而两侧单测都绿，因为它们各自用错了自己的那半边形状。

### 二进制传输

D2.3b2-r5 后，`read_web_package_archive` 返回 `tauri::ipc::Response`，渲染层接收 raw `ArrayBuffer`；结构化请求参数与 raw 响应可以共存。读取已改为 `async` + `spawn_blocking`，避免在 command 主线程读文件并计算摘要。

单包保存仍通过结构化请求中的 `{b64, len}` 信封传字节，并核对长度；标准 base64 decoder 拒绝非法尾随内容。整个本地库归档的导出则采用 begin + raw chunk，native 累计到声明长度后完成 fsync/无覆盖发布，UI 必须消费最终完成确认。

输入预算、输出上限与单次 IPC 块上限是三个概念，见 `DESK-070` / `DESK-071b`；当前共享组装仍使用 `zipSync`，不能因为传输已经分块就声称全链路流式或主线程无阻塞。真实 WebView 内存、吞吐与 raw IPC 回退仍待验收。

业务语义全部留在 TypeScript。索引列由渲染层从**已通过 `LocalCardRecordV1Schema` 校验的
记录**投影而来，native 侧再从 document 里重新提取一遍并逐项比对，不一致即拒绝落盘：

```text
已校验的 LocalCardRecordV1
  -> 投影索引列（只取 native 做选择器必需的 5 个字段）
  -> 序列化完整 document
  -> native 提取索引列并与声明值比对
  -> 一致才落盘
```

两层校验都必要：只有第一层的话，一次 `{...record, updatedAt: 伪造值}` 就能让排序与分页
永久错乱。

分页是 `(updated_at, id)` 的 keyset 游标而非 offset。游标在 IPC 上保持不透明，使 Web 的
IndexedDB adapter 未来可独立改进。软删只写 tombstone、**保留** document，使 `restore` 能
真正恢复可用状态；`purge` 才彻底删除。

**不使用 `serde_json::Value` 作为落盘门禁**：实测它会拒绝 `"\ud800"` 这类孤立代理项转义，
而 JavaScript 的 `JSON.stringify` 会产出它、Web 的 IndexedDB 也照常保存它。因此 document 的
自由载荷走 `Box<RawValue>`，保留原始文本而不实例化 `String`，载荷里的孤立代理项被逐字节
保留（见 `local_card.rs` 的兼容性测试与 `fixtures/desktop-local-cards.json`）。

### 完整性审计（D2.2b）

`audit_local_library` 跑一次只读审计，**只报告不修复**——修复只发生在下一次写入的自愈路径上。
一份说"有问题"的报告比一份说"我替你修了"的报告有用得多：后者让用户失去对库状态的判断依据。

六个桶与它们各自的用户可见性：

| 桶 | 含义 | 用户可见损坏 |
| --- | --- | --- |
| `reference-file-missing` | 引用存在，文件不在 | 是 |
| `reference-bytes-mismatch` | 文件在，摘要或长度不符 | 是 |
| `record-without-reference` | 包记录存在但没有引用行 | 是 |
| `unreferenced-metadata` | 有 metadata 无引用（purge 后的回收候选） | 否 |
| `orphan-file` | 有文件无 metadata（崩溃窗口产物） | 否 |
| `foreign-key-violation` | `PRAGMA foreign_key_check` 报出的违规 | 否 |

第五桶单列的原因：外键方向是"引用行 → 包记录"，数据库**不**约束"每个包记录都必须有引用行"，
而缺引用行的包对用户表现为"打不开"（`readArchive` 返回 `null`），与字节损坏无法区分。

后三桶不算损坏：孤儿文件与无引用 metadata 用户都看不见（前者是崩溃窗口产物，后者是 purge
之后的回收候选），把它们算作损坏会让真正要处理的问题被稀释。外键违规同理——它的症状必然
落到前三个桶之一，单独报警等于同一件事报两次。

报告**必须**携带规模分母（被引用 blob 数、metadata 数、包数）：来自空库的「0 个问题」与
来自 500 个包的「0 个问题」含义完全不同。报告**不得**携带文件路径（`DESK-057`）。

审计在 native 侧持有维护窗口并跑在 `spawn_blocking` 上：单次 SQL 查询是原子的，但
"读 metadata → 读文件 → 读 metadata"不是，save 落在中间会报出假的损坏桶；重算每个 blob 的
SHA-256 是 O(字节) 的工作，同步 command 会冻结 WebView。渲染层因此对 `maintenance-busy`
做有界重试。

### 孤儿 GC（D2.2c）

`collect_local_garbage` 只回收**不在任何引用表**中的 blob。判定**不**看
`last_referenced_at`（`DESK-065`）：一个刚被引用、尚未落该时间戳的 blob 在 GC 眼里就是孤儿。

删除顺序固定为"先 metadata 行、后文件"（`DESK-072`）。反过来崩溃后会留下"metadata 在、
文件不在"——正是 `DESK-051` 禁止的悬空记录，且没有任何自愈路径能修它（写入时找不到对应
引用行）。先删行后删文件，崩溃最多留下孤儿文件，而孤儿文件是**允许存在**的。

软删**不**改变可达性（`DESK-055`）：软删只写 tombstone，引用行不动，因此它的字节仍可达、
GC 不会碰它。只有 purge 让它成为回收候选。这条是"恢复一个删掉的包能真正恢复可用状态"的
前提。

**桶五的包，其字节会被 GC 回收**——这是 `DESK-065` 的直接后果，不是 bug。该 digest 确实不
在引用表里；关键在于**这类包在 GC 跑之前就已经打不开**，所以回收不额外造成损失。真正的
损失发生在引用行丢失的那一刻，由审计的桶五暴露给用户。

结果有五个计数：UI 必须区分"候选集是空的"（库干净或用户还没 purge）与"回收到了东西"——
`gcReclaimedSomething` 单列这个判断。`filesRemoved < reclaimed` 表示有些行的文件本来就不在
（桶一的损坏形态），`filesFailed` 表示权限或 I/O 错误导致文件留下成为孤儿。

D2.3 的导入导出平台桥与双端 `/local-library` 用户页面均已接线；D2.4a 已交付 native 整库备份创建与校验列表；D2.4b 已交付恢复前备份与重启恢复，真机步骤见 [D2.4 验收](../../docs/runbooks/2026-10-03_155000_Desktop整库备份与恢复验收.md)。portable archive 是可移植的自洽列举，不是用于整体替换数据库的备份快照。真机验收步骤见 [D2.5c 收口验收](../../docs/runbooks/2026-10-03_120000_Desktop归档与产品壳真机验收.md)。

## 持久 secret

V1 使用操作系统凭据存储（`keyring`），**不**使用 Stronghold JavaScript API —— 后者要求把
vault master password 交给 renderer，与「已持久化 secret 不可读回」直接冲突。

renderer 可用的能力只有三个：

```text
set_provider_secret(secretRef, value)
has_provider_secret(secretRef)
delete_provider_secret(secretRef)
```

没有明文读取入口，且这条约束同时由三处强制：`SecretStore` trait 上不存在读取方法、
`apps/desktop` 的导出面不含任何读取函数、以及 `@mahoshojo/ai-direct` 的 `SecureVault`
只暴露 `set` / `has` / `delete`。

secret 引用的字符集与长度上限由 `@mahoshojo/contracts/desktop-ipc` 单点定义，
Rust 侧在编译期 `include_str!` 同一份 fixture，两侧测试同时消费，任一侧单方面放宽都会让
另一侧失败。

已知边界：

- Windows Credential Manager 后端已在开发机实测（写入 / 读取 / 删除 / 幂等删除，均无需
  交互式解锁）。
- macOS Keychain 与 Linux Secret Service 后端尚未在真实目标平台验证，属于 D5 发行门禁。
- 触碰真实系统凭据的往返测试默认 `#[ignore]`，本地验证：

  ```bash
  pnpm --filter @mahoshojo/desktop run check:rust -- --ignored
  ```

## 人工配置（config.json）

Desktop 的人工配置文件位于应用配置目录下的 `config.json`（`DESK-SET-004`/`005`，
D5.1-S2）。它是**给人看的**：UTF-8 JSON、顶层 `version: 1`、两空格缩进，设置页
显示真实路径并可手工编辑后「重新加载」生效。

分工刻意不对称：

- **域语义在 TypeScript**（`@mahoshojo/contracts/desktop-config`）：字段登记、
  默认值、非法值降级与诊断定位——设置页与手工修改经同一个
  `parseDesktopConfigText` 解析；
- **native 只做窄面**：固定路径、64 KiB 有界读（内容只在确认不越界时驻留
  内存，revision 的 SHA-256 分块流式计算）、信封级检查（JSON 对象 +
  `version: 1`）、内容级 `sha256:` revision 复核、临时文件 + sync + 原子
  replace（正常替换路径目标全程存在旧版或新版之一）。临时文件已
  `sync_all`，但未做父目录 fsync——崩溃口径是「进程崩溃不留下半写的
  主文件」，不宣称对突然掉电具备完整 durable transaction 保证。

`config.json.bak` 只保留**上一个有效文件**（过同一信封检查的版本）；
被显式覆盖的不可读文件（fatal/invalid-utf8/oversized）隔离为
`config.json.invalid` 供手工打捞，不顶替真正的恢复路径——该恢复先把
原始字节隔离，窗口内主路径可能短暂缺失但字节不丢；落位与缺失首写同为
no-clobber 创建（目标存在即失败，按当前目标平台的底层文件系统语义
实现，不宣称跨平台原子事务），隔离期间外部重建的 `config.json` 按
`config-conflict` 让位而不被覆盖；落位发生非冲突型存储失败时不回搬
`.invalid`——宁可主路径暂缺并报错，也不覆盖隔离窗口里外部可能重建
的新文件（读取经 `invalidPresent` 如实回显隔离位）。缺失文件的首次
写入走 no-clobber 创建，`expectedRevision: null` 语义不靠
check-then-create 窗口。

renderer 可用的命令只有三条，没有任何路径参数（均为 async command +
`spawn_blocking`，文件 I/O 不占主线程）：

```text
desktop_config_read()
desktop_config_write(request)        # expectedRevision 复核，冲突返回 config-conflict
desktop_config_open_directory()
```

行为口径：

- 文件缺失按默认值生效，不写空壳文件；`version != 1`（含未来版本）与 JSON
  语法错误是 fatal——默认值生效、原文不丢，只能显式「恢复默认」覆盖（真实
  revision 仍要复核）；
- 非法字段值按字段规则降级（外链确认→`true`、公告策略→`on-launch`）并进入
  诊断列表；未登记键原样保留、写回时不丢，但同样列诊断；
- 应用内写入与磁盘内容复核：外部修改返回 `config-conflict`，磁盘版本立即
  成为生效值；应用内未落盘的修改收拢为字段级 delta 草稿（`conflictedFields`），
  不自动重放，可显式「基于最新内容重新应用」或放弃——不静默覆盖任何一方；
- 文件里**不存 secret**——凭据只走操作系统 secret store，Provider Profile 与
  SQLite 不迁入、不双写（DESK-SET-003/006）。

当前已登记字段（其余如 `desktop.escapeMenu.enabled`、`publicLibraryCache.*`
归各自消费切片，落地前不出现在设置页）：

| 键 | 值域 | 默认 | 消费者 |
| --- | --- | --- | --- |
| `announcements.checkPolicy` | `on-launch` / `manual` | `on-launch` | 启动公告刷新 |
| `externalLinks.confirmContentLinks` | boolean | `true` | 内容外链确认弹窗 |

## 已知边界

- GUI 交互行为无法在无头 CI 中验证，涉及"实际运行结果"的检查在文档中记为未验证并附复现步骤。
  D2.2a 的单实例拒绝启动因此**未经真实双进程验证**：现有断言走的是同进程两次 `acquire`，
  它复现了同一套 OS advisory 锁语义，但不是两个进程。需要在 `dev:tauri` 下手动启动第二个实例
  确认提示可读。
- Windows 上同源 iframe 会继承宿主 IPC（GHSA-57fm-592m-34r7），因此 Web Package 在任何阶段
  都不会放进 iframe；该能力属于 D4 的独立零 capability webview。
- 审计、GC 与 Web 包归档读取已有 `async fn` + `spawn_blocking`；这不代表所有 I/O 或 renderer 工作都不会阻塞。`zipSync` 仍是同步组装，真实响应性尚未验收；D2.4a 备份已通过 async command + spawn_blocking 执行，维护锁的等待也在 blocking worker 内；实际 WebView 响应性仍需真机验收。

## Creator 问卷动作维护

Creator 的选项和快捷答案按 Web 语义前进；灵感提示仅填入。末题真实用户动作复用正常生成入口，保留 Provider 准备、覆盖确认、single-flight 与 uncertain 警告；草稿恢复、条件流对账和重渲染不得派发生成。实现遵循[页面交互共源 ADR](../../docs/decisions/2026-10-09_072800_现有页面交互共源与草稿恢复修订.md)。

点选写入与提交可能处于同一 React 批次，因此必须从 session 的同步答案重建条件流，并以同一快照收集提交答案、题数和原生资格，不能读取上一帧闭包。导航同时更新题目 key 锚点与 index；按钮/选项提示复用 `getQuestionnaireQuestionPresentation`。改动这些接缝时运行 `tests/creator-page.test.tsx` 与 `tests/creator-session.test.ts`。

## 问卷草稿与保存范围

默认问卷与花名数据以根 `content/` 为权威来源。草稿由单个 DetailsSession 持有，通过 WebView localStorage 保存版本化回答、输出语言、结果和已接收部分正文；上限为序列化后 4 Mi 字符，不存 Provider 凭据、不恢复上游请求。旧草稿需明确恢复或清除；读写失败显式报告，在途生成/保存和未持久化内容阻止路由离开、刷新及原生关闭。

只有点击保存到本地卡库的角色进入 SQLite，并参与 portable archive 与整库备份；页面草稿、未保存结果和部分输出均不在这些备份中。相同摘要采用原子 putIfAbsent，不覆写既有记录或自动恢复墓碑。当前只开放 OpenAI-compatible Direct，在线问卷和其他问卷类型仍待迁移。

## 名字生成服务器通道

`/name` 保留 Direct，服务器执行只使用现有名字 JSON 路由的系统默认配置；页面约束不改其他页的供应商偏好。原始签名响应与 unsigned 展示卡分开，未知结果不自动重试。服务器冷却与 Web 共源，准备失败不计冷却，Direct 不受影响。

请求、签名和验收边界见[唯一 Desktop 计划的经典名字生成段](../../docs/plans/2026-09-30_160100_Desktop客户端阶段实施计划.md)。

## 酒馆转换服务器通道

当前另支持 Hosted 流式，隔离宿主验收见下节；下述为既有 JSON 通道边界。

通用角色与通用情景支持非流式 Direct / Hosted JSON。Hosted 只使用固定 Next 路由 `/api/tavern/convert`，系统配置和目录预设 BYOK 由 Native 注入；自定义连接仍只允许 Direct。原始卡、占位符偏好和 PNG 底图不上传，结果从冻结本机原件补回 `_tavern.raw`，始终未签名。

附件正文单件及合计限 1 MiB，最多 10 件；请求 JSON 在注入前后均限 8 MiB，成功响应仍限 4 MiB，Tavern 错误正文限 64 KiB。Desktop 另对 sourceName、附件 name/type 等非正文字段设有限上限，超限拒绝而不静默截断。未知结果不自动重发；准备期账号变化要求重新确认。设备草稿不授予新账号云保存权限；云端保存需当前已验证账号重新确认。

Tavern 规则结果与已完成 AI 卡可显式新建云端副本或替换当前账号的已有卡。三档裁剪与作者注入大小预估和 Web 共源，云副本不含 `_tavern.raw`，轻量/极简可能损失正文；完整原件、本地结果与草稿不变。未知写入先核对“我的云端卡”，不会自动重发；核对期间保留原输入/裁剪选择，仍可导出本地原件。超限不自动降档，未完成 AI 文本不可入云。Windows/Tauri 与真实账号写入仍需独立验收。

### Tavern Hosted 流式隔离宿主验收

`scripts/desktop-tavern-acceptance.mjs` 用固定合成卡与 loopback mock 驱动正式 Tavern 页面、Native 与 Channel；不调用模型或真实账号。Node 合同测试不代表 Windows/Tauri/WebView2 已验收。

在 Windows 上准备两个**独立、clean、同一 Git tree** 的 checkout，且测试副本已有项目要求的 pnpm/Rust/前端依赖及离线 Cargo 缓存。入口不会安装工具或依赖；缺条件即停止。以下在原 checkout 的 PowerShell 执行，路径按实际修改；state 父目录须已存在，state 自身须不存在：

```powershell
$Copy = 'C:\acceptance\tavern-copy'
$State = 'C:\acceptance\tavern-state'
node scripts/desktop-tavern-acceptance.mjs preflight --test-tree $Copy --state-root $State --origin http://127.0.0.1:24185
node scripts/desktop-tavern-acceptance.mjs prepare --test-tree $Copy --state-root $State --origin http://127.0.0.1:24185
node scripts/desktop-tavern-acceptance.mjs build --state-root $State
node scripts/desktop-tavern-acceptance.mjs launch --state-root $State
```

仅一次性副本固定 Cloud/Arena origin、独立 AppData identifier、WebView 与 SecretStore namespace，并拒绝 release。不要启动日常安装版或导入私有资料；在新窗口酒馆页仅导入 `$State\synthetic-tavern.json`，选通用角色、系统默认、服务器流式。

同次启动内在终端输入 `scenario stop|slow|eof|disconnect|length|rate-limit|probe-mismatch` 切换下次请求；必须等待当前 stream 关闭，冷却仍按正式页面执行。`observe` 输出有界服务端观察，`stop` 只结束本次隔离进程。手动检查：

- `stop`：正文逐步显示，只有正常终态且 invoke settle 后可保存；本地保存、草稿恢复和导出保持原件
- `slow`：收到前缀后手动取消，保留部分正文且不能保存为完成卡；取消后不可自动重发
- `eof`、`disconnect`、`length`：保留部分正文但不可当作完成；`rate-limit` 显示冷却
- `probe-mismatch`：明确拒绝，`observe` 中该场景没有业务 POST

`mock-trace.json` 只记录有限路由/状态/事件数量/故障/提前连接关闭；连接关闭不证明 UI 或 IPC 取消正确。真实窗口行为须另行观察，不以这些文件宣称实机通过。build/launch 单次使用；失败或退出后保留隔离目录，重新验收使用新副本与 state，不清理日常环境。

## Arena 账号凭据边界

Native 登录以 Web origin 的会话 cookie 调用 `/api/auth/verify`，将返回的
`activityToken` 与 `authKey` 一起保存在原系统凭据槽；旧会话缺字段时按需补取。
Hono 托管生成使用 activity token，多人房间 HTTP 使用 `Authorization: Bearer <authKey>`，
两者保留各自的账号断言，不向 Hono 发送 Web cookie，也不放宽 Room 的
`allowActivityToken: false`。Web origin 的预检、战报与对账仍使用 cookie。

派生凭据回填不改变账号或房间租约身份；回填与迟到响应都必须复验原账号代次和
cookie/用户身份。activity token 的到期字段只用于下一次显式请求前的刷新提示，
不是本地验签或授权依据；服务端仍负责认证。换证失败不会发送原业务请求，
已经发出的生成或房间写操作不会因刷新而自动重放。凭据不进入 IPC、导出或日志。
