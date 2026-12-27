# Android 客户端验证工作区

这是[Android 实施计划](../../docs/plans/2026-12-27_233700_Android客户端实施计划.md)的 M1 工程。两套宿主使用相同的 Vite、React 和 TypeScript 页面，以及同一套 Android 原生操作。用于比较平台能力，尚未冻结正式运行时或应用签名。iOS 不在本轮验证范围内。

## 运行边界

- `src/` 只消费公开 workspace 包。Vite 在构建前生成离线百科、预设和静态资源。浏览器可预览布局与不依赖原生能力的功能，涉及设备的操作会明确报错。
- `native/src/main/` 持有受限命令、SQLite、Android Keystore、系统文件选择与分享。凭据不可从桥回读。模型调用只支持一个 OpenAI 兼容连接，原生发送 `POST …/chat/completions`、`stream=true` 并读取 SSE。每次生成均需确认接收方与费用。重试是一次新请求，停止不保证上游免收费用。
- `capacitor/` 是 Capacitor 8 工程，`src-tauri/` 和 `native/tauri/` 是 Tauri 2 工程及模板差异。只加载本包资源。两个包分别使用 `me.colanns.mahoshojo.poc.capacitor` 和 `me.colanns.mahoshojo.poc.tauri`，可以共存。两端互不读取数据。
- 两个 APK 均使用 **Android 调试证书**。优化构建使用 release 变体和代码缩减，仍为验证包。不要提供真实密钥、在其中保存唯一副本，或把这些 APK 当作正式内测升级渠道。CI 每次运行的临时证书可能不同，不能据此验证长期升级。

最低安装 API 为 29，两套宿主目标 API 均为 36。WebView 单独更新。页面使用 Tailwind CSS 4，其[浏览器支持说明](https://tailwindcss.com/docs/compatibility#browser-support)列出 Chrome 111 起步。请使用近期 Android System WebView 并记录版本。AOSP Android 10 镜像自带的 WebView 74 无法加载应用。已知的 AOSP 或 Google 系统组件低于 111 时会显示 Android 原生提醒，其他提供方仍由页面检测样式支持情况。不能由 Android 版本推断浏览器能力。更新 WebView 时请保留应用数据。

## 在 Linux 或 WSL 构建

仓库根按 `.node-version` 与 `package.json` 安装 Node、pnpm，运行 `pnpm install --frozen-lockfile`。准备 JDK 21、Android 命令行工具、平台 36、Build Tools 35.0.0 和 36.0.0、platform-tools。设置 `JAVA_HOME`、`ANDROID_HOME`，确保 `java` 和 `adb` 可执行。选择候选后补齐以下工具。

| 候选 | 工具与构建差异 |
|---|---|
| Capacitor | PATH 中的 Gradle 8.14.3。直接使用本仓的 Android 工程，无须执行 cap sync。 |
| Tauri Mobile | Rust stable、`rustup target add aarch64-linux-android x86_64-linux-android`、NDK 28.2.13676358、Build Tools 36.1.0 和 37.0.0。将 `NDK_HOME` 与 `ANDROID_NDK_HOME` 设为 NDK 目录。使用本地锁定的 Tauri CLI 生成模板及 Gradle wrapper。 |

构建命令在仓库根执行。首次构建需要下载依赖，开发过程无需任何项目服务器凭据。

```sh
pnpm --filter @mahoshojo/mobile run lint
pnpm --filter @mahoshojo/mobile run test
pnpm --filter @mahoshojo/mobile run build
pnpm --filter @mahoshojo/mobile run android:build capacitor debug
pnpm --filter @mahoshojo/mobile run android:build tauri debug
pnpm --filter @mahoshojo/mobile run android:build capacitor optimized
pnpm --filter @mahoshojo/mobile run android:build tauri optimized
```

产物在 `apps/mobile/artifacts/<候选>/<模式>/`，含主 APK、SHA256SUMS 和仅 debug 提供的 androidTest APK。脚本校验包名、调试标志、签名、ZIP 对齐与 ELF 载入段。Tauri 包验证 arm64-v8a 与 x86_64。Capacitor 目前不携带应用原生动态库。不得将生成目录、APK、系统用户目录、SDK 或签名材料纳入版本库。

Tauri 首次执行会生成 `src-tauri/gen/android`，随后由 `scripts/prepare-tauri.mjs` 应用差异。不要在生成目录维护业务逻辑。模板升级时用干净工作区复核脚本的匹配位置和最终 Manifest。两个宿主分别从 `dist-tauri` 与 `dist-capacitor` 打包，同一宿主的不同模式需顺序构建。

## 设备验收

[Android PoC 工作流](../../.github/workflows/mobile-ci.yml)给出完整配置。设备脚本仅用于解锁且没有现存验证包的专用 AVD，基准为 Android 15 AOSP、x86_64。替换以下示例中的设备序列号。测试脚本不会卸载旧安装、清除数据或选用未指定的设备。

```sh
pnpm --filter @mahoshojo/mobile run android:test capacitor emulator-5574
pnpm --filter @mahoshojo/mobile run android:test tauri emulator-5574
```

CI 在全新模拟器上开启飞行模式，关闭 Wi-Fi 和移动数据，确认无默认网络后才安装应用。先执行独立数据库、凭据和网络测试，再单独运行主界面流程。后者会强制重建 Activity，检查本地页面外部资源请求，创建初战存档和回环模型配置，用合成材料完成自由生成、保存到卡库、选角和普通战报，最后确认删除测试连接。文件测试打开系统选择器后取消，不向第三方分享。Tauri 在最后一个窗口销毁时会终止其进程，因此 UI 测试移到后台，由系统在收齐结果后结束进程。脚本将任何崩溃、零测试或失败都视为未通过。

CI 再覆盖安装同一轮构建的优化验证包，调用测量脚本的 `--smoke <候选>` 模式，验证该 APK 能从冷启动进入可交互首页。只上传临时调试产物。

在本地比较性能时，两套验证包需安装在同一专用 AVD 上。以下命令保留应用数据。测量脚本会强制停止这两个验证进程，请先结束生成并保存作品。

```sh
adb -s emulator-5574 install -r apps/mobile/artifacts/capacitor/optimized/maho-poc-capacitor-optimized.apk
adb -s emulator-5574 install -r apps/mobile/artifacts/tauri/optimized/maho-poc-tauri-optimized.apk
node apps/mobile/scripts/measure-poc.mjs emulator-5574 > apps/mobile/artifacts/measurement.json
```

脚本核对设备安装文件与本机构建的 SHA-256，每端预热一次，轮换顺序各测六次。冷启动首帧取系统 TotalTime。普通首页绑定事件并完成两帧后调用 `reportFullyDrawn`，解析系统的 Fully drawn 记录。再等待 1.25 秒，分别取主进程和归属于该应用的 WebView 渲染进程的 PSS、RSS 与进程存续期间 RSS 高水位。PSS 可按采样相加，两个进程的历史峰值不能直接相加。深链启动、首次安装、真实手机和长生成需要分开评估。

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
4. 直连最近一次输出只保留在应用进程内，打开随笔可以查看。新请求会替换它，进程结束后无法取回。不要依赖切后台持续运行。所有试验请使用合成资料和专用测试接口。
