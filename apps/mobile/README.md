# Android 客户端

依照[运行时决策](../../docs/decisions/2026-12-28_093500_Android客户端采用Capacitor的决策.md)，本工程只维护 Capacitor、React、TypeScript 与 Android Kotlin。当前进入[实施计划](../../docs/plans/2026-12-27_233700_Android客户端实施计划.md)中的 M2。对照工程和早期数据见[双宿主验证报告](../../docs/reports/2026-12-28_015000_Android双宿主验证报告.md)。尚未进入正式签名和内测分发。

## 运行边界

- `src/` 只消费公开 workspace 包。Vite 在构建前生成离线百科、预设和静态资源。浏览器可预览布局与不依赖原生能力的功能，涉及设备的操作会明确报错。
- `native/src/main/` 持有受限命令、SQLite、Android Keystore、系统文件选择与分享。凭据不可从桥回读。模型调用只支持一个 OpenAI 兼容连接，原生发送 `POST …/chat/completions`、`stream=true` 并读取 SSE。每次生成均需确认接收方与费用。重试是一次新请求，停止不保证上游免收费用。
- 设置中的直连总时限按本机生效。留空默认不限时，亦可填写 1 至 86400 的整数秒。只在 WebView 本地偏好保存秒数，切换连接后仍有效。每次发送前展示已选时限，原生端按该次确认的秒数限制整次调用，包含等待首段和读取正文。收到片段不会续期，超时保留已读片段，不会重发或自动改走其他通道。时限不会传给服务商，不能保证对方停止计费。
- `capacitor/` 维护 Android 工程、受限的 WebView、原生插件与权限测试。只加载应用内的资源。开发包继续使用 `me.colanns.mahoshojo.poc.capacitor` 以便核对同证书的覆盖安装。请勿将该包名用于正式发行。
- 调试和优化包均使用 **Android 调试证书**。优化构建使用 release 变体和代码缩减，仍为验证包。不要提供真实密钥、在其中保存唯一副本，或把这些 APK 当作正式内测升级渠道。CI 每次运行的临时证书可能不同，不能据此验证长期升级。

最低安装 API 为 29，目标 API 为 36。WebView 单独更新。页面使用 Tailwind CSS 4，其[浏览器支持说明](https://tailwindcss.com/docs/compatibility#browser-support)列出 Chrome 111 起步。请使用近期 Android System WebView 并记录版本。AOSP Android 10 镜像自带的 WebView 74 无法加载应用。已知的 AOSP 或 Google 系统组件低于 111 时会显示 Android 原生提醒，其他提供方仍由页面检测样式支持情况。不能由 Android 版本推断浏览器能力。更新 WebView 时请保留应用数据。

## 在 Linux 或 WSL 构建

仓库根按 `.node-version` 与 `package.json` 安装 Node、pnpm，运行 `pnpm install --frozen-lockfile`。准备 JDK 21、Android 命令行工具、平台 36、Build Tools 35.0.0 和 36.0.0、platform-tools。设置 `JAVA_HOME`、`ANDROID_HOME`，确保 `java` 和 `adb` 可执行。PATH 需包含 Gradle 8.14.3，直接使用本仓的 Android 工程，无须执行 `cap sync`。当前移动工程不需要 Rust 或 NDK。

构建命令在仓库根执行。首次构建需要下载依赖，开发过程无需任何项目服务器凭据。

```sh
pnpm --filter @mahoshojo/mobile run lint
pnpm --filter @mahoshojo/mobile run test
pnpm --filter @mahoshojo/mobile run build
pnpm --filter @mahoshojo/mobile run android:build debug
pnpm --filter @mahoshojo/mobile run android:build optimized
```

产物在 `apps/mobile/artifacts/capacitor/<模式>/`，含主 APK、SHA256SUMS 和仅 debug 提供的 androidTest APK。脚本校验包名、工作区版本、调试标志、签名和 ZIP 对齐。目前不携带应用原生动态库。新增库需复核 ABI 和 16 KiB 的 ELF 载入段对齐。不得将生成目录、APK、系统用户目录、SDK 或签名材料纳入版本库。

页面构建产物由 Gradle 的 `bundleWeb` 同步到应用内。不同模式共用 `dist`，请顺序执行。

## 设备验收

[Android 工作流](../../.github/workflows/mobile-ci.yml)给出完整配置。设备脚本仅用于解锁且没有现存验证包的专用 AVD，基准为 Android 15 AOSP、x86_64。替换以下示例中的设备序列号。测试脚本检查启动状态和保留的包记录。安装主包和测试包时均使用 `adb install -R`，由系统拒绝替换已有包。遇到冲突时停止，不会卸载旧安装、清除数据或选用未指定的设备。

```sh
pnpm --filter @mahoshojo/mobile run android:test emulator-5574
```

CI 在全新模拟器上开启飞行模式，关闭 Wi-Fi 和移动数据，确认无默认网络后才安装应用。先执行独立数据库、凭据和网络测试，再单独运行主界面流程。后者会强制重建 Activity，检查本地页面外部资源请求，创建初战存档和回环模型配置，用合成材料完成自由生成、保存到卡库、选角和普通战报，最后确认删除测试连接。文件测试打开系统选择器后取消，不向第三方分享。测试还通过 `WebViewRenderProcess.terminate()` 主动结束专用 WebView 的渲染进程，在原生恢复页重开首页，取回未完成的合成直连并停止。核对没有产生额外请求，旧页面没有继续收到调用，卡片和初战手牌仍可读。脚本将任何崩溃、零测试或失败都视为未通过。

CI 再覆盖安装同一轮构建的优化验证包，调用测量脚本的 `--smoke` 模式，验证该 APK 能从冷启动进入可交互首页。只上传临时调试产物。

当前验证包版本为 0.0.4（versionCode 4）。对旧开发包做迁移测试时，先在同一台专用设备上用 0.0.1（versionCode 1）、0.0.2（versionCode 2）或 0.0.3（versionCode 3）创建合成作品和测试连接，结束请求并保留导出。分别用 `apksigner verify --print-certs` 核对两个 APK 的调试证书，再以 `adb -s SERIAL install -r` 覆盖安装新版。核对系统显示的版本、卡片、历练手牌、连接名称和密钥状态，运行一次回环请求，旧请求不应被当作待确认。出现不同签名或降级提示时停止，不要自动卸载或清库。

在本地测量时，以下命令保留应用数据。测量脚本会强制停止开发包进程，请先结束生成并保存作品。

```sh
adb -s emulator-5574 install -r apps/mobile/artifacts/capacitor/optimized/maho-poc-capacitor-optimized.apk
node apps/mobile/scripts/measure-android.mjs emulator-5574 > apps/mobile/artifacts/measurement.json
```

脚本核对设备安装文件与本机构建的 SHA-256，预热一次后测六次。冷启动首帧取系统 TotalTime。普通首页绑定事件并完成两帧后调用 `reportFullyDrawn`，解析系统的 Fully drawn 记录。再等待 1.25 秒，分别取主进程和归属于该应用的 WebView 渲染进程的 PSS、RSS 与进程存续期间 RSS 高水位。PSS 可按采样相加，两个进程的历史峰值不能直接相加。深链启动、首次安装、真实手机和长生成需要分开评估。

## 在手机上复测长流

在已允许 USB 调试的测试设备上，使用仓库的 Node 版本与 Android platform-tools。模拟服务仅监听开发机回环地址，使用合成输入，没有外部转发、文件写入或付费 API 调用。以下两条命令分别在两个终端执行。`SERIAL` 需替换为本次测试的设备序列号。若端口映射已存在，先查明来源，避免覆盖其他开发服务。

```sh
node apps/mobile/scripts/fixture-direct.ts
adb -s SERIAL reverse --no-rebind tcp:37453 tcp:37453
```

1. 在设置里填入接口根地址 `http://127.0.0.1:37453/v1`、模型 `mock`，凭据填合成值 `demo-only` 或留空。只对这次回环测试确认明文传输。关闭并重新打开应用，密钥框应为空，保留的连接可发起请求。
2. 在随笔输入小写 `hello`，核实发往回环地址后确认。生成途中点击停止，观察服务端报告客户端断开。等待几秒，无自动重试。再次生成需要重新确认。切到桌面再回到应用，检查是否新增请求。约 18 秒后完成，若系统结束了应用进程，单独记录。
3. 读到末页再返回第一页，导出 TXT。完整内容应为 411,149 字节，SHA-256 与脚本启动时输出一致。可用 `sha256sum` 或 PowerShell `Get-FileHash` 比对。分享只需打开系统选择器并返回。
4. 把合成样本 [maho-fixture.json](./scripts/maho-fixture.json) 复制到手机，在本地卡库中选择文件，预检后导入「巡灯人」。如果先前已经导入，核对记录即可。
5. 在「自由生成」保持默认模板、语言和生成方式，只输入小写 `lamp`，不加附件。确认发送后会得到未签名的「雾桥灯使」。保存到本地卡库并重新打开查看。
6. 在「普通战斗」保持其他选项为默认值。展开「本机角色卡库」，读取并选择刚才两张卡，任意先后顺序均可。确认发送后会看到「桥上的灯」和「两人共同护送小船靠岸」。可导出战报 JSON 再打开。回环服务只接受约定的随笔、自由生成和战斗样本，更改提示词、角色、指引或模型会被拒绝。测试不产生真实排名或官方签名。
7. 在应用中删除测试连接。只在刚才成功创建映射的设备上执行 `adb -s SERIAL reverse --remove tcp:37453`，随后在服务终端按 Ctrl+C。按需撤销本机 USB 调试授权。

## 数据和恢复

1. 卡库接受单张角色、情景 JSON 和只含卡片的本地库 V2 ZIP。单卡含记录信息最多 1 MiB，每份 ZIP 与解压后内容最多 8 MiB。超过一份时逐个选址，保留全部文件，恢复时逐包预检并确认。回收站记录也会导出和参与冲突判断。重复 ID 不覆盖。含 Web Package 的包整包拒绝。
2. 角色历练通过自己的存档入口单独备份。卸载应用会删除本地数据。设置、密钥、生成输入、图片库、故事和对话均不在卡库备份内。
3. 导出选址前将当前文件暂存于应用私有免备份目录。写入成功和首次正常取消会清理，系统中断时保留，用户重开后可重新选址或丢弃。此时先检查原保存位置，系统文件提供程序可能已留下空文件或部分内容。重新选址只处理当前文件。系统分享只授予所选接收方临时读取权，打开面板不表示分享成功。
4. 页面渲染中断时，可从原生提示重新打开首页。未保存的输入可能丢失，已发送的请求可能继续运行。直连的「最近一次生成」只保留在应用进程内，打开随笔可以查看并停止原请求。新请求会替换它，进程结束后无法取回。不要依赖切后台持续运行。所有试验请使用合成资料和专用测试接口。
5. 直连库从 v1 自动升级到 v2。旧请求的防重复记录和连接保留。新请求在发出前标为待确认，读到终态或主动停止时尝试清除标记。应用进程提前结束或标记更新失败时，重开会提醒有几次结果未确认。确认提醒不会发请求，也不会移除原请求 ID。该标记只描述本机状态，不能据它判断服务商是否已处理或计费。
6. 随笔支持主动勾选「为这次随笔保留本机草稿」。默认关闭，仅对本次单条用户输入生效。确认后先保存输入再发请求。正文首段、后续分批和结束时增量写入独立的 SQLite 库，位于应用私有免备份目录。突然中断时可能丢失最后尚未提交的片段。只保留一份，需明确删除后才能保留新的草稿。未勾选的请求不会覆盖已有草稿。删除连接不会删除草稿，卸载或清除应用数据会删除它。卡库和历练备份均不含随笔。
7. 重新进入随笔后，主动选择「取回草稿」才会加载输入与正文。取回操作不访问服务商，也不会继续生成。若原请求仍在运行，请先用「查看最近一次生成」查看或停止。写入失败时优先导出当前可见的正文。草稿包含可读的创作内容，请勿填写真实凭据。
