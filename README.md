# IrisRail

**简体中文** | [English](README_EN.md)

IrisRail 是 **T3 Code** 的非官方插件。你可以在输入框旁查看上下文和剩余额度，在父会话下跟进子任务、打开侧聊或创建聊天分支。macOS 上的可选本机守护还支持多账号额度和宿主隐私设置。

> `v0.9.0` · [MIT](LICENSE) · 零第三方 npm 依赖 · 最近验证通过的 T3 Code 正式版 <!-- t3-stable -->`0.1.13`<!-- /t3-stable -->（编排协议 `v2`） · macOS（Node.js `22.13+`） / Edge MV3 / Userscript

## 安装前后

同一个虚构项目「潮汐图鉴」，分别在原生 T3 Code 和启用 IrisRail 后打开。点击截图可放大。

### 哪个子任务在等我审批？

T3 在父会话上标出「待批准」，右栏也能查看会话关系。启用 IrisRail 后，在左侧展开「子任务 3」，就能看到 Codex 正等审批、Antigravity 正在绘制步道，还有一份完成未读的潮时表。

<p>
  <a href="docs/images/comparison/sidebar-native.png"><img src="docs/images/comparison/sidebar-native.png" alt="原生 T3 Code 侧栏，父会话「编排周末观潮手册」上标有「待批准」" width="340"></a>
  <a href="docs/images/comparison/sidebar-irisrail.png"><img src="docs/images/comparison/sidebar-irisrail.png" alt="启用 IrisRail 的同一侧栏。父会话下展开三项任务，分别为待审批、进行中和完成未读，并标出各自执行的提供方" width="340"></a>
</p>

<details>
<summary><strong>写下一条消息时，能看到哪些用量？</strong></summary>

同一条草稿，模型旁多了本周剩余额度、缓存命中率和输出速度。圆环上的 27.3% 是上下文已用比例，点开就能看用量明细。

**原生 T3 Code**

<a href="docs/images/comparison/composer-native.png"><img src="docs/images/comparison/composer-native.png" alt="原生 T3 的输入框，草稿下方有模型、审批模式、语音和发送按钮" width="694"></a>

**启用 IrisRail**

<a href="docs/images/comparison/composer-irisrail.png"><img src="docs/images/comparison/composer-irisrail.png" alt="同一草稿旁增加周额度剩余 64%、缓存命中 83.3%、输出速度 50 tok/s 和上下文占用 27.3%" width="694"></a>

<details>
<summary>展开用量明细截图</summary>

<a href="docs/images/comparison/composer-detail.png"><img src="docs/images/comparison/composer-detail.png" alt="从仪表栏打开用量明细，查看上下文构成、关联子任务用量、输出速度和 Codex 额度" width="452"></a>

</details>

</details>

<details>
<summary><strong>开着 Codex 会话，怎么查 Antigravity 的额度？</strong></summary>

原生「用量 → 限制」已能查看 T3 上报的额度。这个例子里，两边的 Codex 读数相同。macOS 本机守护配对后，「套餐配额」还列出 Antigravity 的两个模型池，Claude / GPT 的 5 小时余量只剩 18%。

**原生 T3 Code**

<a href="docs/images/comparison/quota-native.png"><img src="docs/images/comparison/quota-native.png" alt="T3 的用量限制页显示 Codex 的 5 小时余量 82% 和周余量 64%" width="696"></a>

**启用 IrisRail**

<a href="docs/images/comparison/quota-irisrail.png"><img src="docs/images/comparison/quota-irisrail.png" alt="IrisRail 套餐配额页保留同样的 Codex 读数，列出 Antigravity Pro 的 Gemini 与 Claude / GPT 模型池，后者的 5 小时余量是 18%" width="580"></a>

</details>

*截图使用 T3 Code Beta 0.1.13 的原版前端和 IrisRail 0.8.0，在隔离浏览器中拍摄。项目、会话、账号和额度读数均为虚构。*

---

## 核心功能

### 输入框仪表栏与用量明细

<img src="docs/images/composer-guide.webp" alt="IrisRail 输入框仪表栏概念示意图（虚构示例）" width="680" />

*手绘概念示意（虚构示例），展示输入框旁核心指标的位置与含义。*

- **常驻仪表栏**：挂载在模型选择器旁，显示当前账号订阅额度、累计缓存命中率、最近 5 秒的输出速度（`tok/s`，任务结束即归零）与上下文占用圆环；宽度收窄时自动按次序折叠次要项。
- **用量明细弹窗**：点击仪表栏展开完整面板，包含上下文已用/上限与构成条（含 65% 压缩参考线与 80% / 模型上报自动压缩阈值，达标后在输入框为空时提供 **`填入 /compact`**）、当前模型与关联子任务累计用量汇总，以及近 3 分钟的输出速度曲线，每 5 秒一个点。窗口均值计入空闲时间。会话均值用有完整回执的已结束主轮次的总输出 token 除以这些轮次的总运行时间。部分轮次缺数据时，数值旁显示已统计轮数和已结束轮数，例如 `3/4 轮`。历史无法读取或没有可统计轮次时显示 `—`。新对话从 `0 tok/s` 开始，有已上报的输入后才显示缓存命中率。
- **多账号额度。** 查看 5 小时和每周窗口的余量与重置时间。新周期先显示观察截止时间。5 小时窗口满 15 分钟、周窗口满 8 小时 24 分钟后，按首个及后续有效读数估算耗尽时间或重置时的余量。桌面端跟随当前 Codex 或 Antigravity 实例。Antigravity 按模型显示 **Gemini** 或 **Claude / GPT** 配额池，也可手动切换查看。API Key、自定义端点和代理连接显示为「自定义网关」。

### 侧栏子任务、分支与侧聊

<img src="docs/images/sidebar-guide.webp" alt="IrisRail 父会话、委派子任务与侧聊关系概念示意图（虚构示例）" width="680" />

*手绘概念示意（虚构示例），展示父会话与委派子任务、侧聊的层级关系。*

侧栏和输入框预览都只收录通过 T3 委派的子任务，执行方可以使用相同或不同的 harness。Codex 通过 `spawn_agent` 派生的临时助手不计入其中。

- **在父会话看进展。** 「子任务 N」后只显示有计数的 **待审批、运行中、失败**，三种提醒可并列。任务成功时，运行提醒消失。打开失败结果后，该任务从失败计数中移除。展开清单可查看成功结果及已读状态。侧聊和聊天分支另列在「关联聊天」下。
- **在清单里处理任务。** 待审批用琥珀色，运行中用蓝色，完成未读用绿色，失败未读用红色。左侧亮条和渐变底色可以分别开关。未读结果的标题加粗，打开后恢复常规字重。将指针停在「完成」或「失败」上可查看已读状态。待答复或认证排在运行中之后，受阻和等待排在未读结果之后。分隔线下依次列出未运行、完成已读和失败已读。
- **同状态的任务按事件时间倒序。** 待审批看请求时间，进行中看本轮开始时间，完成和失败看本轮结束时间。时间相同再看提交时间。打开结果会把它移入已读组，组内仍按结束时间排列。
- **打开子任务和关联聊天。** 单击同环境条目在 T3 右栏打开。右键选择「在主视图中打开」可进入原会话，也可用 `⌘/Ctrl + 点击` 或中键。分支直接跳到已有分支会话。子任务行显示执行方图标、实例缩写和状态，跨环境任务直接进入目标环境。
- **侧聊未读点。** 侧聊收到助手发出的进度消息或最终回复时，标题加粗，行尾显示绿点。在当前窗口的右栏或主视图看到该条消息后，绿点消失。分支会话只显示分支图标，父行只显示关联聊天总数。
- **可选输入框预览。** 在 **设置 → 输入框 → 输入框上方** 开启。主输入框上方最多预览两条待处理或运行中的子任务，其余折叠。
- **聊天分支与划词侧聊。** 可从最近稳定检查点（`latest_stable`）另开独立分支，在分支会话通过 **查看来源会话** 跳回分支起点。划选主时间线文本后，点击 **在侧边聊天中提问** 即可引用到侧聊。侧聊有首条消息后，右键选 **添加到对话** 可将其作为引用放入父会话的下一条草稿。**删除侧聊** 也在右键菜单中，确认后生效。

### 会话整理、20 项操作网格与导出

- **拖动排序（内容跟手）**：拖住会话左侧状态色条即可在同组内调整顺序（支持边缘自动滚动、平滑落位、`Esc` 取消及 `Alt + ↑ / ↓` 键盘调整）。项目文件夹顺序存于 `localStorage`，浏览器与桌面通用；置顶区与活跃区顺序经桌面已配对环境的编排命令持久化。
- **20 项共用操作网格**：设置中的 **快捷图标** 与 **`⋯` 菜单** 共用同一套 20 个位置与顺序——最多点选 **3 个快捷图标**，**删除会话**仅可加入 `⋯` 菜单（沿用 T3 删除确认偏好）。已选图标在菜单页原位置灰，拖动已选项时内容跟手并同步两端顺序（也支持 `Alt + ← / →`）；侧栏变窄时多余图标自动收进 `⋯`，且不与 T3 原生行内按钮重复。右键仍打开完整 T3 原生菜单，默认在末尾追加适用的 IrisRail 操作。
- **会话状态与提醒。** 左侧色条区分运行中、等待子任务、受阻、失败和完成未读等状态。子任务需要审批、答复、认证或计划审查，以及有未读失败结果时，父会话色条也会提示。静息会话默认显示上次运行总耗时。桌面配对后，归档可在 **8 秒内撤销**。后台通知默认关闭，可以按自动任务单独静音成功提醒。
- **导出 Markdown**：优先通过编排接口导出完整历史；若仅能读取当前可见时间线，对话框会明确标注「仅导出当前可见消息」。支持系统保存选择器，不可用时回退为浏览器下载。

---

## 架构与设计

IrisRail 零第三方 npm 依赖，由 [scripts/build.mjs](scripts/build.mjs) 将同一套浏览器运行时打包给 macOS 桌面、Edge MV3 与 Userscript 共用。实际数据流如下：

1. **缓存预渲染**：隔离 UI 先读取 T3 的 IndexedDB（`t3code:connection-runtime` v5）预渲染侧栏与仪表栏，减少冷启动闪烁。
2. **双运行路径**：
   - **浏览器路径（Edge MV3 / Userscript）**：验证当前打开站点的 `v2` 协议后，使用既有登录态经同源 HTTP/WS 读取快照、订阅配置与执行分支/导出。
   - **macOS 桌面路径（可选守护）**：用户 `LaunchAgent` 通过 `DevToolsActivePort` 发现并严格校验 `t3code://app` 主窗口后注入运行时与桥接脚本，同时以官方 `t3 pair` 建立本机回环编排会话，向窗口开放带轮换凭据的 `127.0.0.1:47331/v1/*` 控制接口。
3. **配额如何到达窗口。** 配对的桌面窗口通过 `/v1/view` 取得 T3 额度、本机 CLI 读数和可选 HTTP 来源，按账号实例展示。守护的 `/quota.json` 单独提供自定义 HTTP 来源的 `v1` 数据，未配置时返回空账号列表。浏览器版显示当前 T3 站点提供的额度。

| 层级 | 模块路径 | 职责 |
| --- | --- | --- |
| **共用 UI 与状态适配** | [src/runtime/](src/runtime/)、[src/adapters/](src/adapters/) | Shadow DOM 渲染仪表栏、明细弹窗、设置卡片、侧栏行工具与子任务清单；内置 `Auto / 中文 / EN` 实时本地化。 |
| **页面主世界桥接** | [packaging/edge/navigation-bridge.js](packaging/edge/navigation-bridge.js)、[src/adapters/host-menu.mjs](src/adapters/host-menu.mjs)、[src/adapters/right-panel.mjs](src/adapters/right-panel.mjs) | 在 `MAIN` 世界衔接 T3 路由、右栏、草稿选择、未读同步与原生菜单（Userscript 同上下文直接协同）。 |
| **macOS 本机守护与 CLI** | [bin/irisrail.mjs](bin/irisrail.mjs)、[src/desktop/](src/desktop/) | `LaunchAgent` 生命周期、CDP 主窗口注入、回环 `t3 pair` 会话、宿主隐私控制与 SQLite 维护。 |
| **配额协议与服务** | [src/desktop/provider-quotas.mjs](src/desktop/provider-quotas.mjs)、[src/desktop/quota-probes.mjs](src/desktop/quota-probes.mjs)、[src/quota/](src/quota/) | 多账号额度探测、脱敏缓存、上游自定义 HTTP 源与本机 `v1` 配额服务端点。 |

---

## 安装与使用

仓库已包含预构建产物（`dist/`），克隆后无需先编译即可使用。

### macOS 桌面端（完整能力）

**前提**：macOS、已安装 `/Applications/T3 Code (Beta).app`（编排协议 `v2`）、Node.js `22.13+`。

```sh
git clone https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

1. `enable` 会安装并启动用户登录项 `io.github.dechaosong.irisrail`，并自动调用官方 `t3 pair` 完成本机配对（也可稍后在 **设置 → 本机连接** 手动配对）。
2. 主动启用时，IrisRail 会连接已开调试端口的 T3，或启动尚未打开的 T3。如果 T3 已普通启动，**先保存工作**，再点「重新打开 T3」。此确认框仅在主动启用时出现。
3. 在 **IrisRail 设置 → 本机连接 → 停用 IrisRail** 可保留配置并关闭增强。已接入的窗口可在 **T3 设置 → 外观 → IrisRail** 一键启用。普通启动的 T3 如无此入口，在访达打开 `~/Library/Application Support/IrisRail/Enable IrisRail.command`，或运行 `node bin/irisrail.mjs resume`。
4. 移动仓库目录或切换 Node 路径后，重跑一次 `node bin/irisrail.mjs enable` 即可更新登录项。

**成功信号**：
- `node bin/irisrail.mjs status` 返回 JSON 中含 `"daemon": "ready"`、`"desktop": "connected"`、`"windows": 1`（或 `>= 1`）、`"connection": "connected"` 与非空 `"environmentId"`（若尚未确认重启 T3，`desktop` 会显示 `"dock"`）。
- T3 输入框旁出现用量仪表栏，侧栏行显示状态色条与悬停快捷操作。

### Edge MV3 扩展（Web / 自托管）

1. 打开 `edge://extensions`，开启 **开发人员模式**。
2. 点击 **加载解压缩的扩展**，选择本仓库的 [dist/edge-mv3/](dist/edge-mv3/)。
3. 内置已覆盖 `https://app.t3.codes`、`http://localhost`、`http://127.0.0.1`，刷新 T3 页面即可。
4. 自托管地址请在扩展的 **扩展选项**（[packaging/edge/options.html](packaging/edge/options.html)）填入仅含协议、主机和可选端口的源地址（如 `https://t3.example.org`），授权添加后刷新页面。（Edge 站点权限会覆盖该协议与主机的全部端口。）

**成功信号**：刷新 T3 后输入框旁出现仪表栏（或设置齿轮），**T3 Settings → Appearance** 底部嵌入 IrisRail 设置卡片。

### 用户脚本（Userscript）

1. 在 Tampermonkey / Violentmonkey 导入 [dist/irisrail.user.js](dist/irisrail.user.js)（`@grant none`、`@noframes`、`@run-at document-idle`）。
2. 默认 `@match` 覆盖 `https://app.t3.codes/*`、`http://localhost/*`、`http://127.0.0.1/*`；自托管站点按需补充 `@match` 后保存并刷新页面。

**成功信号**：与 Edge MV3 相同——输入框旁出现仪表栏，且可通过用量明细右上角齿轮或 **T3 Settings → Appearance** 打开设置。

### 设置入口与能力对照

打开设置：点击仪表栏 → 用量明细右上角齿轮；进入 **T3 Settings → Appearance** 底部卡片；或点击会话行 `⋯` 菜单底部 **自定义快捷操作…**。

| 能力 | macOS 桌面端（含守护） | Edge MV3 / Userscript |
| --- | :---: | :---: |
| 输入框仪表栏、上下文明细、吞吐折线与 `/compact` | 支持 | 支持 |
| 侧栏子任务 / 关联聊天、聊天分支、划词侧聊、20 项操作网格 | 支持 | 支持 |
| 拖动排序 | 置顶区、活跃区与项目文件夹 | 仅项目文件夹（`localStorage`） |
| 导出 Markdown、后台通知与按自动任务静音 | 支持 | 同源 `v2` 环境支持完整历史与通知 |
| 归档 8 秒撤销与直连标为未读 | 支持 | 走 T3 原生菜单 / 命令面板（无撤销条） |
| 本机多账号额度探测（Codex / Antigravity 双池）与自定义 HTTP 源 | 支持 | 仅展示 T3 同源已提供额度 |
| 宿主隐私控制（遥测拦截、CLI 检查开关、配对审计、SQLite 清理） | 支持 | 不可用（需本机守护） |

### IrisRail 自身更新

从 v0.9.0 起，**用量明细 → 有新版本**会打开 **隐私与维护 → IrisRail 更新**。这里可以查看正式版说明、检查更新、跳过此版或关闭每日检查。检查只向公开 GitHub 仓库查询版本，桌面端也可以运行 `node bin/irisrail.mjs check-update`。GitHub PR、普通提交和预发布不会触发提醒。

macOS 用户点击 **立即更新** 后，守护使用 Git 下载正式标签、验证 Git 对象和包版本，把新版放在 `~/Library/Application Support/IrisRail/releases/`，并在当前 T3 窗口热加载。当前窗口确认新版后保存切换结果；加载失败会恢复上一版。Edge 用户按设置中的步骤更新 `dist/edge-mv3/`、重新加载扩展并刷新页面。用户脚本通过原脚本管理器更新。

首次从 v0.8.x 迁移时，请先将原安装目录更新到包含更新器的正式版。macOS 登录项用户再运行 `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"` 重载 IrisRail。T3 会话可以保持打开。

### T3 升级后的兼容性

IrisRail 跟踪 T3 Code 的正式发布渠道。首页版本号表示已通过回归并由维护者合入的最高版本。Nightly 和其他预发布版本不保证兼容。[已验证版本](docs/t3-compatibility.json) · [检查记录](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml)

GitHub 每日检查上游新正式版。每个版本都校验官方安装包摘要、运行完整测试，并对照上一个已验证版本列出可能受影响的功能。在临时环境中，测试使用正式版服务读取会话和 SQLite 状态，用原版前端打开仪表栏、切换两个示例账号、从父会话打开子任务右栏，并核对下载的 Markdown 全文。

真实订阅额度、macOS 钥匙串、桌面守护注入和系统保存窗口仍需在桌面端复核。回归失败会更新该版本的同一条 Issue。修复后可在 **T3 stable compatibility → Run workflow** 输入正式 tag 重跑。通过后，工作流为新版本提交文档 PR，由维护者确认并合入。若 GitHub 提示 **Approve workflows to run**，点击即可启动该 PR 的检查。

---

## 代表性配置

<img src="docs/images/settings-demo.png" alt="IrisRail 设置面板、语言切换与宿主隐私界面（虚构示例）" width="520" />

*设置界面在隔离浏览器中渲染，授权记录数与数据库大小为虚构示例。*

顶部可切换 **Auto / 中文 / EN**。默认 `Auto` 依次跟随 T3 页面语言、T3 客户端设置与浏览器语言。场景预设下拉框显示与当前功能开关匹配的预设，其他组合显示「自定义」。切换预设会保留语言、快捷操作顺序和额度显示偏好。

| 预设 | 适用场景 | 相对差异 |
| --- | --- | --- |
| **完整增强**（默认） | 日常完整体验 | 显示额度、输出速度、缓存命中率、状态底色、左侧亮条、行尾操作与关联子任务。静息会话显示上次运行总耗时，设备名可见。 |
| **专注极简** | 减少侧栏与流式干扰 | 保留额度、状态色条与子任务。关闭输出速度、缓存命中、行尾入口、拖动排序与右键追加，静息时间切回相对时间。 |
| **静默省电** | 降低后台开销 | 开启 `powerSave`，关闭全部增强与轮询计时器，仅保留设置入口。 |

| 分类 | 代表性设置项 | 默认值 | 可选 / 说明 |
| --- | --- | --- | --- |
| **输入框** | 仪表栏各项（配额 / 上下文 / 速度 / 缓存） | 额度、速度、缓存开启，上下文关闭 | 全关时保留一个紧凑设置齿轮。 |
| **会话栏** | 行尾入口（`actions`）与操作网格 | **开启**（`图标＋⋯`） | 三个图标依次为归档、标为未读、创建聊天分支。`⋯` 依次选中重命名、置顶、查看子任务、查看关联聊天、查看来源会话、删除，按每行适用的操作显示。 |
| **会话栏** | 静息会话时间（`idleTime`） | `上次运行总耗时` | 可选 `上次运行总耗时` / `默认相对时间` / `隐藏`（T3 运行计时与未读徽章始终保留）。 |
| **会话栏 → 子任务与关联聊天** | 侧栏列表、左侧状态亮条、状态渐变底色、侧聊未读点 | **开启** | 每项都可独立开关。亮条与底色可以同时显示。 |
| **输入框 → 输入框上方** | 在输入框上方显示子任务（`composerSubtasks`） | **关闭** | 在主输入框上方预览子任务。 |
| **输入框 → 右栏输入框** | 在侧聊与子任务中显示用量明细（`sideUsage`） | **开启**，静默省电时关闭 | 点击右栏模型选择器旁的仪表栏可查看子会话用量、刷新或打开此开关。空间收窄时优先保留上下文，其次是账号额度，最后是缓存命中率。 |
| **会话栏** | 后台待处理与完成提醒（`notify`） | **关闭** | 仅在后台且 T3 自身未覆盖该提醒时发送；可按自动任务单独静音成功提醒。 |
| **会话栏** | 左侧亮条（`rowStripe`） | **开启** | 跟随会话行头高度，可与状态底色和拖动排序分别开关。 |
| **会话栏** | 隐藏本机设备名（`hideLocalMachine`） | **关闭** | 开启后收起本机会话的设备名。 |
| **套餐配额** | 百分比方式 / 底栏限额周期 | `剩余百分比` / `仅周限额` | 可切换 `已用百分比`；周期可选 `5h + 周` / `仅周限额`（无周回退 5h）/ `自动预警`。 |
| **套餐配额** | 账号额度 | 当前环境，显示重置时间 | 可关闭重置时间，设置会记住选择。桌面版可跨会话查看本机已配对环境的账号，按提供方筛选并刷新。Antigravity 分列 Gemini 和 Claude / GPT 两个模型池。选中远端环境时会提示额度的查看位置。浏览器版读取当前 T3 站点的额度。 |
| **套餐配额** | 自定义 HTTP 配额源 | 未配置 | 已有额度服务时可按 `providerInstanceId` 补充缺失窗口。保存时验证，之后成功和失败均缓存 30 秒，也可手动重新读取。设置显示域名，移除来源会撤下补充读数。 |
| **本机连接** | 连接诊断 | 直接展开 | 分别查看本机服务、桌面窗口、环境配对和 T3 网络监听范围。 |
| **隐私与维护** | 外部访问授权、遥测、模型工具更新、存储清理 | 沿用宿主设置 | 可跳转到 T3 的已授权客户端列表。清理前显示数据库总占用与待清理会话数，清理后报告实际回收空间。 |

---

## 隐私、数据与范围

- 会话执行、模型调用、登录鉴权与宿主自身遥测由官方 **T3 Code** 负责。IrisRail 是独立维护的非官方插件，自身不含遥测或第三方 npm 依赖。
- **非全离线工具**：以下场景会产生本机或网络通信，请按实际边界评估：

| 路径 | 通信对象 | 触发条件与边界 |
| --- | --- | --- |
| **桌面配对与实时同步** | 本机回环 T3（`127.0.0.1` / `localhost` / `[::1]`） | 通过 `t3 pair` 申请最小权限（`orchestration:read`、`orchestration:operate`、`diagnostics:read`），仅限回环地址。 |
| **IrisRail 插件更新** | 公开 GitHub 正式版元数据 | 启用每日检查或手动检查时查询。点击 **立即更新** 才下载桌面版。 |
| **浏览器同源同步** | 当前打开的 T3 站点 | Edge / Userscript 复用页面既有登录态（`credentials: "same-origin"`）读写 `v2` 接口。 |
| **本机多账号额度探测（仅 macOS 守护）** | 本机 `codex` / `antigravity` CLI 及其上游服务 | 仅针对非代理 / 非 API Key 实例；Antigravity 在无头防弹窗沙箱中运行，但 CLI 本身会向对应云端账号服务查额度。 |
| **可选外部链接与自定义 HTTP 源** | 用户填写的 HTTP(S) URL / `chatgpt.com` 用量页 | 自定义配额源默认关闭（配置后无凭据 `GET`）；ChatGPT 用量链接仅在缺失 Codex 额度时渲染，点击才打开。 |
| **宿主隐私控制（仅 macOS 守护，手动开启）** | 本机窗口、`launchctl`、T3 `settings.json` 与 `statev2.sqlite` | 开启「拦截 T3 遥测」仅阻断已接入桌面窗口对 `ingest.t3.codes` 与 `*.ingest.t3.codes` 的请求，并设置 `DO_NOT_TRACK=1`、`T3CODE_TELEMETRY_ENABLED=false`、`T3CODE_OTEL_SDK_DISABLED=true`（关闭时还原旧值）；**不保证覆盖其他宿主或模型提供方的网络请求**。清理 SQLite 前会自动备份（保留最近 2 份 `0600` 备份）并仅删除非运行态已删会话的明细残留。 |

- **本机安全与原生权衡**：
  - 守护仅监听 `127.0.0.1`（默认端口 `47331`），`/v1/*` 校验 `Host`、`Origin: t3code://app` 及每窗口轮换的 32 字节凭据（`x-irisrail-window`，90s 过期、40s 轮换）；CLI 通过 `0700` 目录下的 `0600` 套接字 `control.sock` 通信。
  - CDP 仅注入经验证的 `t3code://app/*` 顶层主窗口（跳过预览、画中画、OAuth、登录、配对与访客窗口）。需注意：桌面注入依赖 `--remote-debugging-port=0`，同一 macOS 用户下能读取 `DevToolsActivePort` 的本机进程理论上也可访问该回环调试端口。
  - 配对 Bearer Token 仅存于 macOS 钥匙串（不写入页面 `localStorage`）；额度缓存自动剔除含 `@` 的邮箱字符串，系统通知正文也会对邮箱脱敏。

<details>
<summary>本机存储键与文件路径参考</summary>

- **macOS 钥匙串**：服务 `io.github.dechaosong.irisrail.environment`，账号 `local-t3`。
- **浏览器 `localStorage`** 保存 `irisrail.settings.v1`（设置）、`irisrail.folderOrder.v1`（项目文件夹顺序）、`irisrail.relationRead.v1:*`（子任务已读标记）和 `irisrail.quotas.cache.v1`（脱敏配额缓存）。`irisrail.sideChatRead.v1:*` 按环境和侧聊记录已读助手回复的 ID 和更新时间。
- **macOS 守护目录**（`~/Library/Application Support/IrisRail/`，`0700`）：`control.sock`、`quota-cache.json`（保留 7 天）、`quota-source.json`、`host-privacy.json`、`activation.json`（启用状态及提示外观）、`Enable IrisRail.command`、`backups/`（`0600`，最多保留 2 份 `statev2.sqlite` 备份）。
- **LaunchAgent 配置**：`~/Library/LaunchAgents/io.github.dechaosong.irisrail.plist`。

</details>

---

## 升级、卸载与开发

- **升级**请从 **隐私与维护 → IrisRail 更新** 操作。首次迁移和各安装方式的步骤见上方「IrisRail 自身更新」。
- **卸载**：
  - macOS 用户若曾开启「拦截 T3 遥测上报」，先在 **设置 → 隐私与维护** 关闭以还原 `launchctl` 环境变量。再运行 `node bin/irisrail.mjs disable`，并在 **T3 设置 → 共享与访问 → 已授权的客户端** 撤销 `IrisRail` 授权。如需彻底清理，可手动移除 `~/Library/Application Support/IrisRail` 与钥匙串条目。
  - Edge / Userscript：移除扩展或用户脚本并刷新页面。
- **开发与验证**（Node.js `22.13+`；浏览器集成测试需本机 Microsoft Edge，可用 `IRISRAIL_TEST_EDGE` 指定路径）：
  ```sh
  npm run build   # 重新打包 dist/ui-runtime.js、dist/irisrail.user.js 与 dist/edge-mv3/
  npm test        # 运行 node --test test/*.test.mjs
  npm run check   # 依次执行构建与全量测试
  ```

欢迎从自己的 Fork 向 `main` 提交 PR。若改动影响 `dist/`，请将重新构建的产物一起提交。合入前须由 `@dechaosong` 审批，并通过发布产物一致性检查和 macOS 上的全量测试（含 Edge）。

<details>
<summary>CLI 子命令与独立 HTTP 配额服务参考</summary>

- 查看全部 CLI 子命令：`node bin/irisrail.mjs --help`（含 `enable`、`disable`、`status`、`daemon`、`daemon render-plist`、`launch`、`attach`、`quota-server`、`--version`，源码见 [bin/irisrail.mjs](bin/irisrail.mjs)）。
- 独立启动本机 HTTP 配额服务（默认 `http://127.0.0.1:47331/quota.json`，另提供 `/healthz`）：
  ```sh
  node bin/irisrail.mjs quota-server [--port 47331] [--config FILE] [--management-key KEY]
  ```
  `--config` 支持直接提供 `v1` 配额 JSON、`{ "stateFile": "..." }` 或导出 `collect` 函数的 `{ "provider": "./provider.mjs" }`；可选通过 `--management-key` 或环境变量 `IRISRAIL_MANAGEMENT_KEY` 启用 Bearer 鉴权。格式定义见 [src/quota/schema.mjs](src/quota/schema.mjs) 与 [src/quota/server.mjs](src/quota/server.mjs)。

</details>

---

## 许可与声明

- 本仓库源码采用 [MIT 许可证](LICENSE)。
- **T3 Code** 以及内嵌于 [src/runtime/providers/](src/runtime/providers/) 的第三方品牌名称与标识（`codex.svg`、`claude.svg`、`antigravity.png`）仅用于在界面中识别对应宿主或模型提供方，归各自权利人所有，**不包含在本项目的 MIT 再许可范围内**，亦不代表任何官方隶属、背书或标志授权。
