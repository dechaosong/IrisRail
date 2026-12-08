<h1 align="center"><img src="docs/images/overview/irisrail.png" width="48" height="48" align="absmiddle" alt=""> IrisRail</h1>

<p align="center">T3 Code 的非官方插件。在侧栏跟进子任务与关联聊天，在输入框实时看额度、缓存和速度，并逐轮分析上下文与跨会话用量。</p>

<p align="center"><a href="#macos-桌面版">安装桌面版</a> · <a href="#edge-扩展">Edge 扩展</a> · <a href="#用户脚本">用户脚本</a><br><sub><a href="#原生-t3-与-irisrail-对比">功能对比</a> · <a href="#更新恢复与卸载">更新与卸载</a> · <a href="#数据权限与安全">权限与隐私</a> · <a href="README_EN.md" lang="en">English</a></sub></p>

[IrisRail v2.0.1](https://github.com/dechaosong/IrisRail/releases/tag/v2.0.1) · 已验证的 T3 Code 正式版 <!-- t3-stable -->`0.1.15`<!-- /t3-stable --> · [MIT 许可](LICENSE)

## 实机对比

以下截图来自 T3 Code 0.1.15，使用演示会话和虚构账号。点击图片可看原图。

### 1. 侧栏：子任务、关联聊天与状态标记

| 原生 T3 | 启用 IrisRail |
| --- | --- |
| [![原生侧栏仅在父会话上显示状态徽章](docs/images/compare/zh/sidebar-native.png)](docs/images/compare/zh/sidebar-native.png) | [![增强侧栏在父会话下展开子任务清单与关联聊天，并用亮条、底色和未读加粗标出状态](docs/images/compare/zh/sidebar.png)](docs/images/compare/zh/sidebar.png) |

父会话下方直接展开委派子任务与关联聊天，折叠时汇总待审批、运行中和未读失败数；主会话与子任务均有独立的状态底色和左侧亮条。

### 2. 输入框：实时额度、缓存命中与输出速度

**原生 T3**

<a href="docs/images/compare/zh/composer-native.png"><img src="docs/images/compare/zh/composer-native.png" width="720" alt="原生输入框显示草稿、模型选择器、审批模式和发送按钮"></a>

**启用 IrisRail**

<a href="docs/images/compare/zh/composer.png"><img src="docs/images/compare/zh/composer.png" width="720" alt="增强输入框在模型选择器旁实时显示套餐额度、输入缓存命中率和最近 5 秒输出速度"></a>

在模型选择器旁实时显示剩余配额、缓存命中率和最近 5 秒输出速度，点开即可查看上下文占用、3 分钟速度走势、子任务合计用量与会话分析。

### 3. 额度：原生额度页与插件账号总览

| 原生 T3 | IrisRail 账号总览 |
| --- | --- |
| [![原生 T3 的额度页面](docs/images/compare/zh/quota-native.png)](docs/images/compare/zh/quota-native.png) | [![IrisRail 账号总览同屏显示 Codex 与 Antigravity 多账号及模型池的剩余额度、重置时间、重置卡与可用点数](docs/images/compare/zh/accounts.png)](docs/images/compare/zh/accounts.png) |

在已配对的 Mac 上，任意本机会话都能打开统一账号总览：同屏对比 Codex（含 5 小时/周额度、额度重置卡到期时间与可用点数）与 Antigravity（Gemini、Claude / GPT 模型池），支持按提供方筛选与单独刷新。

## 原生 T3 与 IrisRail 对比

| 区域 | T3 原生能力 | IrisRail 补充增强 |
| --- | --- | --- |
| **侧栏与会话操作** | 会话分组、运行计时、审批与未读徽章、右键和 `⋯` 菜单。设备名和图标由 **设置 → 外观 → 侧边栏线程行 → 自定义** 控制。 | 在父会话下展开子任务和关联聊天。折叠时显示待审批、运行中与未读失败数。可分开调整状态底色和亮条，突出项目标题，配置最多 3 个行尾快捷操作，或用拖动和键盘排序。 |
| **侧聊与分支** | 选中回复正文在右栏发起侧聊、将侧聊添加到主对话、删除侧聊，以及在原生右栏查看子任务。 | 在侧栏父会话下归拢侧聊与分支、标记侧聊未读回复（加粗与绿点）、从最近稳定检查点一键创建聊天分支并返回来源会话，以及在右栏显示当前侧聊或子任务自己的上下文、额度和缓存读数。 |
| **输入框与用量** | 模型选择、审批模式与发送控制。 | 模型旁实时展示套餐额度、缓存命中率、最近 5 秒输出速度与可选上下文圆环；明细面板提供上下文占比、`/compact` 快捷填入、近 3 分钟速度曲线、子任务合计用量与可选单条回答 token 明细；独有的 **会话分析** 与 **用量统计**。 |
| **套餐配额** | 查看提供方限额，在 **设置 → 智能体提供方 → 添加 HTTP 来源** 接入自己的额度服务。 | 在已配对的 Mac 上同屏比较账号和模型池，查看 Codex 每张重置卡的到期时间、可用点数和窗口消耗预测。Antigravity 可按模型池设置重置后激活。 |
| **会话过程** | 展示回合消息、工具调用、错误与历史分页。 | 两个默认关闭的可选开关：手动折叠单次失败或已停止回合的中间过程（保留最终错误），以及打开长会话后自动逐页加载更早轮次。 |
| **系统浏览器打开**（macOS 桌面版） | 消息内 HTTP(S) 网页链接提供 **在系统浏览器中打开**。 | 为消息里的 `.html` / `.htm` 文件和右栏的网页、HTML 标签补上同名操作；配对本机时从原位置打开本地 HTML（保留相对路径样式、脚本和图片），右键后台标签时保持当前标签选中。 |
| **本机维护与隐私**（macOS 桌面版） | 管理授权客户端和遥测，在 **设置 → 维护 → 提供方更新检查** 控制模型工具的后台检查。 | 在窗口内更新 IrisRail，失败时自动回滚。查看本机连接与监听范围，拦截遥测域名，或在自动备份后清理已删除且已停止会话的 SQLite 残留。 |

## 核心功能细览

### 会话分析与用量统计

点模型选择器旁的用量读数，选择 **查看会话分析** 可分析当前会话（在右栏侧聊或子任务中打开则对应右栏会话）；选择 **所有会话用量** 或进入 **IrisRail 设置 → 用量统计** 可横向比较当前环境中未归档的会话（含子任务）。

| 会话分析 | 用量统计 |
| --- | --- |
| [![会话分析显示逐轮上下文占用曲线，并可下钻单轮输入构成与工具输出](docs/images/features/zh/session-analysis.png)](docs/images/features/zh/session-analysis.png) | [![用量统计按日期、项目与模型汇总输入用量、加权缓存命中率与各会话明细](docs/images/features/zh/usage-statistics.png)](docs/images/features/zh/usage-statistics.png) |

- **会话分析**：在 **概览** 的上下文曲线上点选任意一轮，查看该轮窗口占用与相对上一可比较回合的增幅；进入 **回合与工具** 查看输入、缓存读取、输出及已记录的命令输出原文（按可见正文拆出的类别会标注为估算，工具输出大小以字节计）；在 **缓存与压缩** 对比各轮缓存读数与压缩记录。近期快照缺少早期回合时，可点 **加载完整历史** 补齐。
- **用量统计**支持按日期、项目或模型筛选。重新打开时先显示已保存结果，再读取新增或有变化的会话。**统计覆盖**列出有完整回执和缓存读数的轮数，命中率按输入 token 加权。点选日期和会话可定位当天上下文增长最多的可比较回合，返回后保留筛选。需要早期记录时可从 **近期快照** 切换为 **完整历史**。

### 实时速度、单条回答与右栏读数

- **输出速度**：**近 5 秒速率** 在主会话流式输出时先估算、收到回执后校准，5 秒无新输出或任务停止后归零；**近 3 分钟均值** 包含空闲时间；**会话均值** 仅纳入回执完整的已结束主轮次，缺数据时标注覆盖轮数。
- **上下文与压缩**：明细中始终可看上下文占比，也可在设置里开启输入框圆环。达到 65% 参考线或模型上报的自动压缩阈值时，可点 **填入 /compact** 写入空草稿，确认后再发送。
- **单条回答用量**：默认关闭。在 **IrisRail 设置 → 输入框 → 回答下方** 开启 **显示本轮 token 用量** 后，已完成回答的时间左侧会显示本轮主模型 token 总数，点击可看输入、缓存读取、输出和耗时。
- **右栏读数归属**：侧聊或子任务在右栏显示自己的上下文与缓存读数，额度跟随当前所选账号；右栏变窄时依次优先保留上下文、额度、缓存。

### 跨账号额度与重置后激活（macOS 桌面版）

- **Codex 额度重置卡与可用点数**：用量明细和账号总览将模型池百分比、重置卡张数与可用点数分开展示；仅当来源给出余额读数（含明确返回的 `0`）时显示可用点数。开启 **显示重置时间** 后，配对 Mac 会向 Codex 查询并按到期先后列出每张卡的本地时间与时区（无期限标注「永不过期」，浏览器版使用 T3 提供的总数与最近到期日）。
- **消耗预测**在窗口经过 5% 后开始计算。5 小时窗口需观察 15 分钟，周窗口需观察 8 小时 24 分钟。API Key、代理和自定义端点显示为 **自定义网关**。卡片提示缺少权限时，可在 **T3 设置 → 智能体提供方** 为对应实例开启 **用量访问**。
- **自定义 HTTP 配额来源**由 T3 管理。IrisRail 按 `providerInstanceId` 匹配账号，补充缺少的窗口。以前在 IrisRail 保存过地址的用户仍可读取、重试或移除旧来源。迁移时先在 T3 添加同一地址，确认原生额度页已有读数，再从 IrisRail 移除旧来源。
- **Antigravity 重置后激活**：在 Antigravity 账号下展开 **重置后激活额度窗口**，可分别对 Gemini 与 Claude / GPT 模型池的 **7 天** 和 **5 小时** 窗口独立开启，默认全部关闭。窗口到期时发送一条简短任务（同池两窗同时到期只发一次），任务保留在左栏便于查看、归档或删除；待提供方回报新截止时间后更新显示。

### 侧栏定制、预设与会话过程

从 **T3 设置 → 外观 → IrisRail** 或用量明细右上角齿轮进入设置，界面语言支持自动、中文和英文。

| 预设 | 适用场景 |
| --- | --- |
| **完整增强**（默认） | 显示行尾快捷操作、状态亮条与底色、上次运行耗时，以及模型旁的额度、缓存与速度。 |
| **专注极简** | 保留额度、会话状态与关联聊天；收起缓存、测速与行尾操作，关闭拖动排序和附加右键项。 |
| **静默省电** | 收起增强界面并暂停实时采样，随时可从设置切回。 |

- **外观与行尾操作**：主会话与子任务的状态底色和左侧亮条可分别在 25%–175% 间微调（默认 100%），侧聊与分支也可按需启用子任务状态色；**突出显示项目标题** 默认关闭，开启后可选预设色或自选颜色。行尾默认提供归档、标为未读、创建聊天分支（最多 3 个，空间不足自动收进 `⋯`），可调整顺序或加入 **导出 Markdown**（优先导出完整历史，仅可见消息时会在文件内注明）。
- **整理与提醒**：支持拖动左侧短条或 `Alt + ↑ / ↓` 调整组内顺序（配对桌面版可调置顶区与活跃区）；桌面归档提供 8 秒撤销；后台提醒默认关闭，开启后对审批、提问、失败和普通会话完成发出提醒，定时任务成功完成时保持静默。
- **会话过程**（**输入框 → 会话过程**，两项均默认关闭且切换预设时保留）：**允许折叠失败或停止的回合** 可点击「本轮失败」或「本轮已停止」收起工具调用、进度与已恢复重试，保留用户输入、最终回答、最终错误与待处理请求；**自动加载更早的轮次** 通过 T3 历史分页逐步补齐早期对话。
- **HTML 文件与浏览器标签**（**输入框 → HTML 文件与浏览器标签**，默认开启）：控制 macOS 桌面版对消息内 HTML 文件与右栏网页 / HTML 标签的外部浏览器补充入口；正文 HTTP(S) 链接始终走 T3 原生菜单。

## 安装

三种安装方式共用同一套侧栏、输入框、会话分析与用量统计。需要跨账号额度总览、本地 HTML 原路径打开、窗口内热更新或本机维护时，选 **macOS 桌面版**；浏览器版直接读取当前 T3 站点提供的用量。

### macOS 桌面版

先准备 Git、**Node.js 22.13 或更高版本**，并确认已将 T3 安装到 `/Applications/T3 Code (Beta).app`（[下载 T3 Code](https://github.com/pingdotgg/t3code/releases)）。在准备长期保留插件的目录执行：

```sh
git clone --depth 1 --branch v2.0.1 https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
```

打开任意 T3 会话，点模型旁的用量读数即可确认已接入。之后照常启动 T3 即可；若重启 Mac 后窗口需要重新打开才能接入，IrisRail 每次启动 T3 最多自动提示一次，选「稍后」可继续工作，准备好时按 `⌘ 空格` 搜索 **IrisRail** 即可恢复。

### Edge 扩展

1. 下载并解压 [irisrail-edge-v2.0.1.zip](https://github.com/dechaosong/IrisRail/releases/download/v2.0.1/irisrail-edge-v2.0.1.zip)（如已克隆仓库，也可直接选用 [dist/edge-mv3/](dist/edge-mv3/)）。
2. 打开 `edge://extensions`，开启「开发人员模式」，点击「加载解压缩的扩展」并选择包含 `manifest.json` 的目录。
3. 刷新 T3 页面。

### 用户脚本

将 [irisrail.user.js](https://github.com/dechaosong/IrisRail/releases/download/v2.0.1/irisrail.user.js)（或本地仓库中的 [dist/irisrail.user.js](dist/irisrail.user.js)）导入 Tampermonkey 或 Violentmonkey，然后刷新 T3 页面。

### 自托管站点

Edge 扩展与用户脚本默认匹配 `https://app.t3.codes` 以及本机 HTTP 页面 `http://localhost/*`、`http://127.0.0.1/*`。如需接入自托管 T3 站点：

- **Edge 扩展**：在扩展的「选项」页添加你的自托管站点源并授权访问。
- **用户脚本**：在脚本管理器中为该脚本添加对应的 `@match` 规则。

## 更新、恢复与卸载

- **更新**
  - **macOS 桌面版**（`0.9.0+`）：在已接入窗口点 **用量明细 → 有新版本**，或进 **IrisRail 设置 → 隐私与维护 → IrisRail 更新** 点击 **立即更新**。守护进程会拉取正式版 tag 并校验 Git 对象与包版本，待当前窗口确认加载新版后才保存切换，失败自动回滚。也可在安装目录运行 `node bin/irisrail.mjs check-update` 手动检查。
  - **Edge 扩展**：用新版文件替换原扩展目录内容，在 `edge://extensions` 点「重新加载」后刷新 T3。
  - **用户脚本**：在 Tampermonkey 或 Violentmonkey 中直接更新脚本。
- **检查状态与恢复**
  - 在 **IrisRail 设置 → 本机连接** 查看服务、窗口、配对与监听状态，或在安装目录运行 `node bin/irisrail.mjs status`（正常为 `daemon: ready`、`desktop: connected`、`connection: connected`）。
  - 重启 Mac 或先前选择了「稍后」时，通过聚焦搜索打开 **IrisRail**（或 `~/Applications/IrisRail.app`），或在安装目录运行 `node bin/irisrail.mjs resume`。在设置中停用插件会暂停启动提示并保留已有配置。
  - 从旧版升级：`v1.0.0` 也可打开 `~/Library/Application Support/IrisRail/Enable IrisRail.command` 恢复；从 `0.8.x` 首次升级时，先更新原安装目录文件，再执行 `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"` 重载登录项。
- **卸载**
  - **macOS 桌面版**：如曾开启 **拦截 T3 遥测上报**，请先在 **隐私与维护** 中关闭以恢复原值；随后在安装目录运行 `node bin/irisrail.mjs disable`，并在 T3 的已授权客户端列表中撤销 IrisRail。
  - **Edge 扩展 / 用户脚本**：在对应扩展或脚本管理器中移除后刷新 T3。

## 数据、权限与安全

模型调用和账号登录均由 T3 与所选提供方处理，IrisRail 自身不采集遥测。

> **macOS 桌面版安全提示**：桌面接入会为本机 T3 开启一个本地调试端口，**同一 macOS 用户下能够读取端口文件的其他本机进程也可能访问该端口**。如不希望开启本地调试端口，可改用 Edge 扩展或用户脚本。

| 范围 | 访问内容与存储位置 |
| --- | --- |
| **会话与配对** | 浏览器版复用当前 T3 站点登录态。桌面版使用官方 `t3 pair` 流程经本机回环地址通信，配对凭据存入 macOS 钥匙串；界面偏好、排序与已读标记保存在客户端。 |
| **本机窗口接入** | 守护进程接入前会校验目标为 T3 主窗口，仅对 T3 桌面主窗口注入运行时。 |
| **额度与更新** | macOS 桌面版可通过本机 Codex 和 Antigravity CLI 查询提供方额度；更新检查读取 GitHub 公开 Releases，执行更新后下载至 `~/Library/Application Support/IrisRail/releases/`。 |
| **浏览器扩展权限** | Edge 扩展仅申请 `scripting`、`storage` 及上述默认站点权限；额外自托管域名使用 `optional_host_permissions`，仅在你手动添加后生效。 |
| **隐私与本地清理** | 桌面版可查看外部授权，在已接入窗口拦截 T3 遥测域名。清理已删除且已停止运行的会话残留前会自动备份 SQLite，并保留最近两份备份。 |

## 开发与兼容

三个安装目标共用 [UI 运行时](src/runtime/) 和 [T3 数据适配器](src/adapters/)，[macOS 守护进程](src/desktop/) 与 [CLI](bin/irisrail.mjs) 负责窗口接入、配对与本机额度查询。在仓库根目录运行 `npm run check` 可构建全部分发产物并执行测试（浏览器测试使用 Microsoft Edge）。

项目持续跟踪 T3 正式版与编排协议 `v2`。发现新版本后，每日兼容检查会校验官方 macOS arm64 包的校验和，并在隔离宿主中用虚构数据验证会话历史、原生菜单、右栏、草稿模型、未读标记、用量、Markdown 导出及右键后台 HTML 标签读取原文件内容；真实订阅、钥匙串、桌面窗口接入与系统保存面板另做人工验收。[兼容记录](docs/t3-compatibility.json) · [检查结果](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml) · [报告问题](https://github.com/dechaosong/IrisRail/issues)
