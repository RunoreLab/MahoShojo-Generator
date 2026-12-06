# 站内功能速览（从生成到对战）

> 作者：[末伏之夜](https://github.com/notuhao)  
> 更新时间：2026-12-06

如果你是第一次来，可以把本站理解成三件事：

1) **生成内容**：魔法少女 / 残兽 / 情景（JSON 文件）  
2) **管理内容**：把文件保存到本地库或云端，按需要编辑和分享
3) **让内容上场**：在竞技场生成战报

## 1) 推荐流程（最不容易迷路）

1) 去任意生成器生成一份设定（角色/残兽/情景）；如果你想把问卷、自由说明和规则车卡拼在一起，就用[创作工作台](/creator)，然后下载 JSON，或按页面提供的选项保存到本地库或云端
2) 去[角色管理](/character-manager)整理与编辑，或在[本地库](/local-library)管理本机数据；如果你要和万途生态互通，也可以导入/导出万途 Card
3) 去[简洁竞技场](/battle)或[完整竞技场](/arena)选择参战者与模式，生成战报；需要地点、前情、组织、事件等参考资料时，可以额外加入素材
4) 想参与排位/上榜：再阅读 strict/free 口径与审核口径（见下方相关条目）

## 2) 入口速查（点到即玩）

### 内容生成

- [魔法少女生成器](/name)：基于名字快速出卡
- [奇妙妖精大调查](/details)：深度问卷，更像“人物小传”
- [危险残兽大调查](/canshou)：生成宿敌或对手
- [创作工作台](/creator)：组合问卷、自由说明与规则车卡，生成结构化魔法少女、通用角色卡或通用情景卡
- [箱庭物语](/scenario)：生成或整理情景卡
- [自由生成](/free)：任意提示词 + 选择 Schema 生成数据卡

### 创作辅助（0.7.0+）

- [魔法茶会](/magic-tea-party)：角色与情景自由组合的长期剧情对话，会话保存在本机；网页与桌面版的连接、图片和归档能力不同，见茶会条目
- [角色组队](/character-party)：把多张角色卡拼成“队伍卡”
- [酒馆生态](/tavern)：SillyTavern 角色卡 PNG 导入/导出

### 对战竞技

- [简洁竞技场](/battle)：用较精简的界面快速生成战报
- [完整竞技场](/arena)：使用完整配置，体验连续战报、素材注入、多人房间、Web 战报与 Web 包等功能

### Web 战报与 Web 包（v0.10.0+）

- **Web 战报**：在竞技场把战报格式从 `Markdown` 切到 `Web（实验性）`，AI 直接生成一份可以点的 HTML 战报；结果区可切「普通显示 / Web 显示」并进入沉浸显示
- **Web 包**：包是「引擎 + 素材」，AI 只生成包指定的**一个数据文件**；内置预设「竞技场新闻」可直接选用，也可在「Web 包」区块导入自己的本地 ZIP
- 权限模型：包在受限环境中运行；网页端另有可选的同源授权，确认前请先阅读风险说明。桌面端通过隔离窗口运行，不提供网页端的同源授权选项

上手说明见：`/encyclopedia/web-report`

### 本地库（v0.10.0+）

- 数据卡、Web 包和图片可以保存在本机，无需登录；本地数据不会因为登录同一账号而自动跨设备同步。多数选卡弹窗提供「本地库」页签，多人房间等场景有例外
- 填充入口包括数据卡详情中的「存到本地库」，以及部分导入区的保存选项；Web 包导入时请留意是否勾选「导入时保存到本地库」
- [本地库](/local-library)提供数据卡回收站和卡片与 Web 包的归档导入/导出；归档不包含独立图片或 API Key。桌面端另有本机整库备份，覆盖范围与恢复方式见本地库指南
- ⚠️ 网页端清除本站数据可能删除本地内容；清理前请先按需要导出和备份

详见：`/encyclopedia/local-library`

### 最快体验多人（v0.9.0+）

1) 进入[完整竞技场](/arena)，点击 **打开多人房间** 并创建房间（需登录）
2) 把房间码发给朋友，朋友凭房间码加入
3) 朋友可以围观战报，也可以编辑配置后提交提案，由房主审阅接受
4) 房主确认配置后开始生成，所有人实时看到同一份战报

想玩“多人跑团”？让每人提案一个自己的角色，并在角色「行动」里写下本轮行动引导，最后由房主汇总生成。详见：`/encyclopedia/arena-multiplayer`

### 内容管理

- [角色管理](/character-manager)：导入、编辑和替换数据卡，管理公开状态与标签，也可导入/导出万途通用角色卡
- [本地库](/local-library)：管理本机数据卡、图片与 Web 包归档
- [成长升华](/sublimation)：让角色根据经历生成“进化后”的新形态

### 生态互通（0.8.2+）

- 顶部导航「生态」：酒馆生态、万途驿站、万途竞技场、废土车卡、废土旅途等入口
- [酒馆生态](/tavern)：SillyTavern 角色卡 PNG 导入/导出
- 万途驿站：多世界角色与故事生成入口平台；当前包含废土行迹设定集、问卷、车卡、旅途与站点级竞技场
- 万途 Card：以 `cardKind + name + content + fields` 为核心的 JSON 资料卡协议；本站首版支持角色卡导入/导出与竞技场素材注入

### 展示与记录

- [排行榜](/ranking)：排位相关展示与筛选
- [个人页](/me)：战报记录与个人设置等
- [百科目录](/encyclopedia)：规则解释、术语与玩法攻略
- [调查院（网页版）](https://mahoshojo.colanns.me/investigation)：公开数据卡众查与当前案件处理入口；参与需要符合页面所示资格

## 3) 常见问题（普通用户版）

### 我需要登录吗？

- 不登录也能体验大多数生成与对战功能（以页面提示为准）。
- **登录后**，你才能把数据卡保存到云端、替换已有卡，并参与部分与排位相关的严格口径。

### 我看到“账号迁移提醒”是什么意思？

- v0.8.0 起，用户系统进入新认证体系迁移窗口。
- 如果你还在使用旧密钥登录，请在[网页账号设置](https://mahoshojo.colanns.me/settings?section=account)完成“设置登录密码（迁移）”。
- 详细步骤见：`/encyclopedia/auth-migration`。

### 为什么会有冷却时间？

为控制公共资源与滥用风险，部分生成有冷却时间。若你使用自备 API Key（在页面里选择自定义供应商并填写 Key），某些页面会有更短的冷却时间。

### 连续战报和魔法茶会有什么区别？

- 连续战报仍然是 **竞技场战报**：保留胜负、战报卡片、角色状态更新与章节链，现在还支持显式章节规划。
- 魔法茶会更像 **长期剧情聊天 / 跑团容器**：自由度更高，但不等价于竞技场战报。
- 如果你想写“同一场竞技之后的下一章、分支结局、赛后余波”，或想明确控制“总共写几章”，优先用连续战报；如果你想做自由互动长对话，再看 `/magic-tea-party`。

### 素材注入和辅助情景有什么区别？

- **主情景 / 辅助情景**只在情景模式下承担舞台设定。
- **素材注入**在普通竞技场模式也能用，适合补充地点、组织、事件、前情、问卷或外部资料卡。
- 素材只作参考，不会自动变成随机判定事件；使用素材时默认不计严格排位。

### 为什么会跳转到“逮捕”页面？

通常是输入/输出命中了敏感词或内容安全策略拦截。建议先备份文本，再用更中性的表达改写；也可以查看百科里的自救说明。

## 相关条目

- 角色生成（/name、/details、/canshou）：`/encyclopedia/character-generator`
- 创作工房（/creator）：`/encyclopedia/creator`
- 通用数据卡（Markdown）：`/encyclopedia/general-cards`
- 自由生成：`/encyclopedia/free-generator`
- 魔法茶会（功能与快速开始）：`/encyclopedia/magic-tea-party`
- 角色组队：`/encyclopedia/character-party`
- 本地库：`/encyclopedia/local-library`
- 酒馆生态联动（SillyTavern）：`/encyclopedia/tavern-ecosystem`
- 万途生态互通：`/encyclopedia/wantu-ecosystem`
- 档案馆（角色管理）：`/encyclopedia/archive`
- 账号迁移指南：`/encyclopedia/auth-migration`
- 账号登录与安全：`/encyclopedia/account-security`
- 竞技场：`/encyclopedia/arena`
- Web 战报使用说明：`/encyclopedia/web-report`
- 竞技场多人模式：`/encyclopedia/arena-multiplayer`
- 连续战报会话：`/encyclopedia/continuous-battle-story`
- 排位与排行榜：`/encyclopedia/ranking`
- 引导 / 裁判事件 / 读写状态：`/encyclopedia/guidance`
- 公开与审核机制：`/encyclopedia/review`
- 箱庭物语（情景生成器）：`/encyclopedia/scenario-generator`
- 情景卡进阶（继承与长线）：`/encyclopedia/scenario-advanced`
- Web 战报数据卡创作进阶：`/encyclopedia/web-data-card-authoring`
- Web 包创作指南：`/encyclopedia/web-package-authoring`
- 敏感词与逮捕：`/encyclopedia/sensitive-words`
