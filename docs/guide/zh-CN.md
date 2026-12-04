# IrisRail 使用指南

[回到首页与安装](../../README.md) · [English](en.md)

图中的「潮汐图鉴」是虚构项目。截图取自隔离运行的 T3 Code `0.1.13`，会话、账号与用量都是演示数据。点击图片可看原图。

## 子任务

T3 已经会在父会话上标出需要审批。IrisRail 在这条会话下加了一份清单。展开 **子任务 3**，可以看到图例等你确认、步道还在绘制、潮时表已完成。点任意一项都会打开对应的原生右栏，父会话仍在主视图中。

| 原生 T3 | 启用 IrisRail |
| --- | --- |
| [![原生侧栏在周末观潮手册上标出待批准](../images/guide/zh/sidebar-native.png)](../images/guide/zh/sidebar-native.png) | [![同一会话下展开三个子任务，各有执行方图标和当前状态](../images/guide/zh/sidebar.png)](../images/guide/zh/sidebar.png) |

主会话和缩进的子任务都用较淡的状态底色和左侧亮条。折叠时只列出非零的待审批、运行中和未读失败数。展开时，未读结果的标题加粗。清单依据 T3 记录的委派关系建立，同一执行工具发起的委派也能出现。提供方内部创建的临时助手留在其执行记录中。

## 侧聊与分支

在主对话中选中文字，点 **在侧边聊天中提问**。助手回复后，侧聊条目会加粗并亮起绿点。右键点 **添加到对话** 会把引用放进父会话的草稿，发送时机由你决定。

<a href="../images/guide/zh/related.png"><img src="../images/guide/zh/related.png" alt="侧聊和雨天备选分支同列于关联聊天，侧聊的右键菜单已展开" width="410"></a>

要单独尝试一条路线，在会话行点 **创建聊天分支**，从最近的稳定检查点开始。通过 **在主视图中打开** 可进入已有分支，用 **查看来源会话** 回到起点。删除侧聊前会再次确认。

## 用量与速度

主输入框里的「周 64%」指账号本周剩余配额，「缓存 79.2%」是当前会话输入 token 的缓存命中比例，「36 tok/s」是最近 5 秒的输出速度。点数字打开明细，可分别查看当前模型、关联子任务和上下文占用。

<a href="../images/guide/zh/composer.png"><img src="../images/guide/zh/composer.png" alt="主输入框在模型选择器旁显示周额度、缓存和实时速度" width="680"></a>

<details>
<summary>查看同一输入框在原生 T3 中的样子</summary>

<a href="../images/guide/zh/composer-native.png"><img src="../images/guide/zh/composer-native.png" alt="原生输入框显示同一条草稿、模型选择器、审批模式和发送按钮" width="680"></a>

</details>

| 用量明细 | 速度曲线 |
| --- | --- |
| [![明细分开显示上下文、当前模型和关联子任务用量](../images/guide/zh/usage.png)](../images/guide/zh/usage.png) | [![速度图显示近 5 秒读数、近 3 分钟均值与会话均值](../images/guide/zh/throughput.png)](../images/guide/zh/throughput.png) |

- **近 5 秒**根据主会话的流式输出先估算，有用量回执后校准。窗口内没有新输出，或任务结束时，读数归零。
- **近 3 分钟**包含空闲时间。**会话均值**用已结束主轮次的总输出 token 除以这些轮次的总运行秒数，只纳入回执完整的轮次。缺数据时显示覆盖轮数，无可统计轮次则显示 `—`。
- **上下文**可在明细中查看，也可在输入框设置开启圆环。达到 65% 参考线或模型上报的自动压缩阈值后，可用 **填入 /compact** 把命令写入空草稿，确认后再发送。

### 查看一条回答的用量

回答用量默认关闭。在 **IrisRail 设置 → 输入框 → 回答下方** 开启 **显示本轮 token 用量** 后，已结束且回执完整的回答会在时间左侧显示本轮主模型的输入与输出 token 总数。点数字打开浮层，可看输入、其中命中缓存的输入、输出和运行耗时。只有部分回执时，这里显示「本轮用量不完整」，点开可看已有读数。


<a href="../images/guide/zh/reply-usage.png"><img src="../images/guide/zh/reply-usage.png" alt="点击回答时间左边的 token 数可查看本轮用量" width="320"></a>

### 右栏里的读数属于谁

打开侧聊或子任务时，右栏使用它自己的上下文和缓存读数。额度跟随所选账号，所以父会话和侧聊可以同时显示「周 64%」，但上下文占用不同。右栏变窄时优先保留上下文、其次是额度、再是缓存。输出速度在主输入框查看。

| 侧聊 | 侧聊自己的用量明细 |
| --- | --- |
| [![侧聊在原生右栏讨论图例，输入框显示该账号额度和侧聊上下文](../images/guide/zh/side-chat.png)](../images/guide/zh/side-chat.png) | [![侧聊的上下文占用 18.8%，缓存命中率为 60%](../images/guide/zh/side-usage.png)](../images/guide/zh/side-usage.png) |

## 跨账号额度

在已配对的 Mac 上，从任一本机会话进入 **IrisRail 设置 → 套餐配额**。可以比较各 Codex 账号的 5 小时和每周余量，也可以展开 Antigravity 的不同模型池。重置时间默认可见，支持按提供方筛选以及单独或全部刷新。

<a href="../images/guide/zh/accounts.png"><img src="../images/guide/zh/accounts.png" alt="两个 Codex 账号和 Antigravity 模型池分别显示剩余百分比及重置时间" width="650"></a>

<details>
<summary>对照原生 T3 的 Codex 额度页</summary>

<a href="../images/guide/zh/quota-native.png"><img src="../images/guide/zh/quota-native.png" alt="原生 T3 按 5 小时和每周窗口展示两个 Codex 账号" width="650"></a>

</details>

**Codex 额度重置卡。** 用量明细在可用点数上方显示当前账号的卡数，包括 0 张。在本页对应的账号下，可以按从近到远的顺序看每张卡的本地到期日期、时分和时区。提供方明确标为无期限的会显示「永不过期」。有些响应只带总数，或只列出部分卡，此时会注明还有几张未提供到期时间。浏览器使用 T3 提供的总数与最近到期日，配对的 Mac 可向 Codex 查询逐卡明细。

<a href="../images/guide/zh/reset-cards.png"><img src="../images/guide/zh/reset-cards.png" alt="额度重置卡数量在可用点数上方" width="380"></a>


用量明细会根据每个窗口自己的消耗速度，估算用完时间或重置时余量。各窗口先观察周期的 5%，5 小时窗口对应 15 分钟，周窗口对应 8 小时 24 分钟。API Key、代理和自定义端点按「自定义网关」显示。可选 HTTP 额度源默认未配置，配置后会按账号实例补充缺失窗口。

## 设置与会话操作

从 **T3 设置 → 外观 → IrisRail** 或用量明细的齿轮进入。语言支持自动、中文和英文。

| 预设 | 适合的用法 |
| --- | --- |
| 完整增强（默认） | 在行尾直接操作，查看状态亮条、渐变底色、上次运行耗时，以及模型旁的额度、缓存和速度。 |
| 专注极简 | 保留额度、会话状态和关联聊天，收起缓存、测速与行尾操作，关闭拖动排序和附加右键项。 |
| 静默省电 | 收起增强界面、暂停实时采样，仍可从设置切换回来。 |

- **会话栏**可以独立调整任务状态底色、左侧亮条、侧聊未读点和设备名。行尾默认是归档、标为未读和创建分支，最多放三个快捷图标，空间不足时多余操作收进 `⋯`。可调整顺序或加入 **导出 Markdown**。导出优先读取完整历史，若只能读取可见消息，文件会注明范围。
- **会话整理**支持拖动排序。配对桌面端可调整置顶区和活跃区，项目顺序保存在当前客户端。桌面归档有 8 秒撤销时间。后台待处理和完成通知默认关闭。
- **输入框**可以单独开启上方子任务预览（默认关闭）或调整右栏用量入口（默认开启）。

## 浏览器与自托管

在 Edge 扩展选项中添加自托管 T3 的站点源。使用用户脚本时，在脚本管理器中为该站点添加相应的 `@match`。已克隆仓库也可以直接加载 [Edge 扩展目录](../../dist/edge-mv3/) 或导入[分发脚本](../../dist/irisrail.user.js)。Edge 更新时替换原扩展目录内容，在 `edge://extensions` 点「重新加载」并刷新 T3。用户脚本从原管理器更新。

## 更新、恢复与卸载

在已接入的 macOS 窗口中，点 **用量明细 → 有新版本**，或进入 **IrisRail 设置 → 隐私与维护 → IrisRail 更新**。可查看发布说明、手动检查、跳过某版或关闭每日检查。下图用虚构的 `v1.2.1` 更新通知演示操作。

<a href="../images/guide/zh/update.png"><img src="../images/guide/zh/update.png" alt="演示账号的更新页面，包含发布说明、立即更新和每日检查开关" width="620"></a>

桌面 `0.9.0` 起支持 **立即更新**。守护进程下载正式标签并校验 Git 对象和包版本，当前窗口回报新版后才保存切换结果。加载失败会回滚。**本机连接**列出服务、窗口、配对和监听状态。从安装目录运行 `node bin/irisrail.mjs status` 可核对 `daemon: ready`、`desktop: connected` 和 `connection: connected`。

- **重启 Mac 后**照常打开 T3。如看到重新打开提示，保存工作后可选择「重新打开 T3」，也可选择「稍后」。稍后要启用时，用聚焦搜索打开 **IrisRail**，或打开 `~/Applications/IrisRail.app`。在设置中停用插件会暂停启动提示并保留配置。
- **从旧版本恢复**时，`v1.0.0` 可打开 `~/Library/Application Support/IrisRail/Enable IrisRail.command`，或从安装目录运行 `node bin/irisrail.mjs resume`。`0.8.x` 首次升级时先更新原安装目录，再用 `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"` 重新加载已启用的登录项。
- **卸载**桌面版时，如启用过 T3 遥测拦截，先在隐私设置中关闭以恢复原值。随后在安装目录运行 `node bin/irisrail.mjs disable`，并在 T3 的已授权客户端中撤销 IrisRail。Edge 扩展和用户脚本从相应管理器移除后刷新 T3 即可。

## 数据与权限

| 功能 | 会访问什么 |
| --- | --- |
| 会话与配对 | 浏览器使用当前 T3 站点的登录态。桌面使用官方 `t3 pair` 配对，通过本机回环接口通信，凭据保存在 macOS 钥匙串。界面设置、排序与已读标记保存在客户端。 |
| 本机窗口 | 守护进程会检查目标是否为 T3 主窗口。能读取调试端口文件的同一 macOS 用户进程也可访问该端口。 |
| 额度与更新 | macOS 可通过本机 Codex 和 Antigravity CLI 查询提供方服务。更新检查读取 GitHub 正式发布信息，选择更新后下载到 `~/Library/Application Support/IrisRail/releases/`。 |
| 隐私与清理 | 桌面可查看已授权客户端、管理模型工具的更新检查，并在已接入窗口拦截 T3 遥测域名。清理已删除且已停止运行的会话明细前会备份 SQLite，保留最近两份备份。 |

正式版兼容检查使用隔离宿主和虚构数据。真实订阅、钥匙串、桌面窗口接入和系统保存面板另做人工验收。[兼容记录](../t3-compatibility.json) · [桌面实现](../../src/desktop/) · [CLI](../../bin/irisrail.mjs)
