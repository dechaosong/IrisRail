# IrisRail

**简体中文** · [English](README_EN.md)

IrisRail 是 T3 Code 的非官方插件。它把委派任务和侧聊放回所属会话，把额度、缓存和输出速度放到模型选择器旁。macOS 桌面版还可以跨账号查额度，在当前窗口热更新插件。

[**v1.1.0**](https://github.com/dechaosong/IrisRail/releases/tag/v1.1.0) · 已验证的 T3 Code 正式版 <!-- t3-stable -->`0.1.13`<!-- /t3-stable --> · [安装](#安装) · [MIT](LICENSE)

## 功能实拍

下面用虚构项目「潮汐图鉴」演示一次实际操作。所有截图均来自隔离环境中的 T3 Code 0.1.13，使用虚构的会话、账号和读数。点击图片可查看原图。

### 在父会话下找到需要审批的子任务

「编排周末观潮手册」出现了审批提示。展开 **子任务 3**，就能看到 Codex 正等你确认地图图例、Antigravity 正在绘制海岸步道，而潮时表已经整理完毕。点击任务可在 T3 原生右栏打开，主会话留在原处。

| 原生 T3 Code | 启用 IrisRail，展开子任务 |
| --- | --- |
| <a href="docs/images/guide/zh/sidebar-native.png"><img src="docs/images/guide/zh/sidebar-native.png" alt="原生侧栏在「编排周末观潮手册」上显示待批准" width="320"></a> | <a href="docs/images/guide/zh/sidebar.png"><img src="docs/images/guide/zh/sidebar.png" alt="同一父会话下列出校对地图图例（待审批）、绘制海岸步道（运行中）和整理潮时表（完成未读）" width="320"></a> |

折叠时只显示有计数的待审批、运行中和未读失败。展开后也能看到完成的任务，未读结果标题加粗。亮条和渐变底色可以分别开关。这里展示由 T3 记录了委派关系的任务，包括使用相同执行工具的子任务；提供方内部的临时助手不单独列出。

### 用侧聊问一个细节，用分支试另一条路线

在主时间线选中一段话，点 **在侧边聊天中提问**，就可以单独讨论「图例用哪种线型？」。侧聊有新回复时，标题加粗、右侧亮起绿点。右键选 **添加到对话**，会把这段侧聊作为引用放进主会话的下一条草稿，由你决定何时发送。

<a href="docs/images/guide/zh/related.png"><img src="docs/images/guide/zh/related.png" alt="关联聊天里同时有一条带未读绿点的侧聊和一条雨天路线分支，右键菜单含在主视图中打开、添加到对话及删除侧聊" width="405"></a>

要保留原方案并试做雨天路线，可从会话行创建聊天分支。分支从最近的稳定检查点开始，右键 **在主视图中打开** 会进入已有分支，可从 **查看来源会话** 找回起点。

### 在模型旁看用量和输出速度

写下一条草稿时，输入框已经显示本周剩余 **64%**、缓存命中 **79.2%**、输出速度 **36 tok/s**。点击这组数字，明细里可以看到上下文已用 **68.8%**，还可以单独查看三个关联子任务合计的 **13.6k tokens** 及其缓存命中率。

<a href="docs/images/guide/zh/composer.png"><img src="docs/images/guide/zh/composer.png" alt="主输入框的模型和审批模式旁显示周额度、缓存命中率和实时输出速度" width="660"></a>

| 用量明细 | 吞吐速率 |
| --- | --- |
| <a href="docs/images/guide/zh/usage.png"><img src="docs/images/guide/zh/usage.png" alt="上下文已用 68.8%，可填入 /compact，下方分别显示当前模型和三个子任务的用量" width="378"></a> | <a href="docs/images/guide/zh/throughput.png"><img src="docs/images/guide/zh/throughput.png" alt="最近 5 秒速率为 36，最近 3 分钟均值为 26，会话均值为 29 tok/s" width="355"></a> |

- **近 5 秒速率**看的是主会话刚刚产生的输出。流式文本先估算，收到用量回执后校准。近 5 秒没有输出，或任务结束，输入框显示 `0 tok/s`。
- **近 3 分钟均值**包含空闲时间，对应图中的虚线。**会话均值**用有完整回执的已结束主轮次的总输出 token 除以这些轮次的总运行秒数。部分轮次缺数据时会显示覆盖轮数，没有可统计的轮次时显示 `—`。
- **上下文圆环**可在输入框设置中开启，默认可从明细查看。达到 65% 参考线或模型上报的自动压缩阈值后，可点 **填入 /compact** 写入空草稿，再自行发送。

<details>
<summary>查看同一条草稿在原生 T3 中的样子</summary>

<a href="docs/images/guide/zh/composer-native.png"><img src="docs/images/guide/zh/composer-native.png" alt="未启用插件时，同一条草稿下方是模型、审批模式、语音和发送按钮" width="660"></a>

</details>

### 在右栏查看侧聊或子任务自己的用量

打开刚才的侧聊，右栏模型旁显示它自己的上下文占用 **18.8%**。点开后可以看到缓存命中 **60%**，并能刷新用量或进入设置。额度跟随所选账号，父会话和侧聊使用同一个账号时会看到相同余量。

| 侧聊右栏 | 从右栏打开的用量明细 |
| --- | --- |
| <a href="docs/images/guide/zh/side-chat.png"><img src="docs/images/guide/zh/side-chat.png" alt="右栏中正在讨论图例的线型，输入框旁显示该侧聊的账号额度和上下文" width="365"></a> | <a href="docs/images/guide/zh/side-usage.png"><img src="docs/images/guide/zh/side-usage.png" alt="侧聊明细显示 18.8% 上下文、60% 缓存命中，以及刷新与设置入口" width="330"></a> |

右栏变窄时优先保留上下文，其次是额度，再是缓存。可在 **输入框 → 右栏输入框** 关闭该入口；吞吐曲线和 `/compact` 在主输入框提供。

### 跨账号比较额度，决定下一项任务用哪个模型

在已配对的 Mac 上，从任意本机会话打开 **设置 → 套餐配额**。示例中的两个 Codex 账号本周分别剩 **64%** 和 **41%**。同一 Antigravity 账号下，Gemini 模型池的 5 小时额度还剩 **73%**，Claude / GPT 池只剩 **18%**。

<a href="docs/images/guide/zh/accounts.png"><img src="docs/images/guide/zh/accounts.png" alt="套餐配额按账号和模型池列出 5 小时与每周余量、重置时间，并标出当前会话所用的账号" width="580"></a>

重置时间默认显示，可以按提供方筛选、单独刷新或全部刷新。用量明细还会估算用完时间或重置时的余量。每个周期先观察 5%，5 小时窗口为 15 分钟，周窗口为 8 小时 24 分钟。浏览器版展示当前 T3 站点提供的额度。

<details>
<summary>查看原生 T3 对这两个 Codex 账号的限额显示</summary>

<a href="docs/images/guide/zh/quota-native.png"><img src="docs/images/guide/zh/quota-native.png" alt="原生 T3 的用量限制页按 5 小时与周窗口展示两个 Codex 账号的余量" width="650"></a>

</details>

### 从用量明细发现新版，在当前窗口更新

用量明细出现 **有新版本** 时，点击即可跳到 **隐私与维护 → IrisRail 更新**。图中使用 `0.9.0` 窗口和示例发布说明，展示升级至 `1.0.0` 前的界面。可以先读说明、跳过此版，也可以自己点 **检查更新**。

<a href="docs/images/guide/zh/update.png"><img src="docs/images/guide/zh/update.png" alt="macOS 更新页面显示当前窗口 v0.9.0、可更新至 v1.0.0、立即更新和每天检查开关" width="580"></a>

macOS 点击 **立即更新** 后，本机守护下载正式标签、校验 Git 对象和包版本，并将新版加载到当前 T3 窗口。窗口确认新版本后才保存切换结果，加载失败会恢复旧版。每日检查只查询 GitHub 的正式 Release；普通提交或 PR 合入不会产生更新提醒。Edge 和用户脚本会显示各自的更新步骤。

## 安装

### macOS 桌面版

需要 Git、Node.js **22.13 或以上**，以及安装在 `/Applications/T3 Code (Beta).app` 的 T3 Code 桌面端。把仓库放在准备长期保留的位置。

```sh
git clone --branch v1.1.0 --depth 1 https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

`enable` 启动用户登录项并通过官方 `t3 pair` 配对。首次启用时，如果已打开的 T3 需要重新打开以接入插件，请先保存工作，再确认提示。`status` 显示 `daemon: ready`、`desktop: connected` 和 `connection: connected` 后，打开会话即可看到仪表栏。使用 `0.9.0` 或更高版本的桌面更新器，可以直接从设置更新。

从 `v1.1.0` 起，照常打开 T3 即可。如果当前窗口需要重新打开才能接入 IrisRail，插件会在 T3 启动并进入前台时提示一次。选 **稍后** 可以继续工作，本次启动期间保持安静。准备好后，在聚焦搜索中输入 **IrisRail**，或打开 `~/Applications/IrisRail.app`，再选 **重新打开 T3**。

<details>
<summary>从 0.8.x 桌面版首次迁移</summary>

先将原安装目录中的文件更新为此正式版。已启用登录项的用户可在终端运行以下命令重新加载插件服务，T3 会话可以保持打开。

```sh
launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"
```

</details>

### Edge 扩展与用户脚本

| 安装方式 | 操作 |
| --- | --- |
| **Edge 扩展** | 下载并解压 [Edge 扩展包](https://github.com/dechaosong/IrisRail/releases/download/v1.1.0/irisrail-edge-v1.1.0.zip)。在 `edge://extensions` 开启开发人员模式，点 **加载解压缩的扩展**，选择包含 `manifest.json` 的目录，刷新 T3。已克隆仓库也可直接加载 [dist/edge-mv3](dist/edge-mv3/)。 |
| **用户脚本** | 下载 [irisrail.user.js](https://github.com/dechaosong/IrisRail/releases/download/v1.1.0/irisrail.user.js)，在 Tampermonkey 或 Violentmonkey 中导入，刷新 T3。仓库也包含[同一份脚本](dist/irisrail.user.js)。 |

浏览器版默认适用 `https://app.t3.codes` 和本机 `localhost`、`127.0.0.1` 的 HTTP 页面。自托管 T3 可在 Edge 扩展选项添加站点源，或为用户脚本补上对应的 `@match`。升级 Edge 扩展时，用新版替换原来加载的文件夹内容，在扩展页点 **重新加载** 并刷新 T3；用户脚本通过原管理器更新。

## 常用设置与会话操作

点击用量明细的齿轮，或进入 **T3 设置 → 外观 → IrisRail**。语言支持自动、中文和英文。首次安装选用 **完整增强**。

| 预设 | 启用后的变化 |
| --- | --- |
| **完整增强** | 模型旁显示额度、缓存和速度；侧栏显示状态底色、亮条和行尾操作。静息会话显示上次运行耗时。 |
| **专注极简** | 保留额度、会话状态和关联聊天，收起测速、缓存和行尾入口，关闭拖动排序和右键追加项。 |
| **静默省电** | 收起增强界面并暂停实时采样，保留设置入口。 |

- **输入框**控制主仪表栏、上方子任务预览（默认关）和右栏用量（默认开）。**会话栏 → 子任务与关联聊天** 单独控制条目、左侧亮条、渐变底色与侧聊未读点。
- **会话行尾**默认依次是归档、标为未读和创建聊天分支，最多放三个快捷图标；空间不足时收进 `⋯`。在 **会话栏** 可调整顺序、添加 **导出 Markdown** 或改变右键附加操作。导出优先读取完整历史，降级时会明确标出仅导出可见消息。
- **会话整理**支持拖动排序。配对桌面端可调整置顶区和活跃区，项目文件夹顺序保存在当前客户端。桌面归档可在 8 秒内撤销。设备名默认可见，后台待处理与完成通知默认关闭。
- **本机连接**列出服务、窗口、配对和监听状态。点 **停用 IrisRail** 可暂停插件并保留配置，暂停期间不会提示。重新启用可从 T3 外观页进入，也可搜索 **IrisRail**。`v1.0.0` 用户可打开 `~/Library/Application Support/IrisRail/Enable IrisRail.command` 或执行 `node bin/irisrail.mjs resume`。

## 隐私与数据

IrisRail 自身不含遥测。对话执行、登录和模型调用由 T3 及所选提供方处理。插件会按使用的功能访问以下位置。

| 用途 | 数据流向与控制方式 |
| --- | --- |
| 会话、用量和已读状态 | 浏览器复用当前 T3 站点的同源登录态。桌面守护与本机 T3 通过回环接口通信，配对凭据保存在 macOS 钥匙串。设置、排序与已读标记保存在客户端。 |
| 账号额度 | macOS 可通过本机 Codex / Antigravity CLI 查询相应的提供方服务。API Key、代理及自定义端点归为自定义网关。可选 HTTP 额度源默认未配置，配置后按账号实例补充缺失的窗口。 |
| 更新 | 每日检查可关闭。检查时读取公开 GitHub Release 元数据；选择更新后才下载桌面版，存放在 `~/Library/Application Support/IrisRail/releases/`。 |
| 宿主隐私与清理 | 桌面端可查看已授权客户端、管理模型工具更新检查，并在已接入窗口拦截 T3 的遥测域名。清理已删会话前先备份 SQLite，保留最近两份备份。 |

桌面集成会为 T3 开启本机调试端口。同一 macOS 用户下能读取调试端口文件的进程也可访问这个端口。守护仅向经验证的 T3 主窗口加载插件。[桌面连接实现](src/desktop/) · [宿主隐私开关](src/desktop/host-privacy.mjs)

## 兼容、开发与卸载

IrisRail 跟踪 T3 Code 正式发布渠道和编排协议 `v2`。每日兼容检查校验官方 macOS arm64 包摘要，运行测试，并在隔离环境验证原版 T3 的会话历史、右栏、用量与 Markdown 导出。首页的 T3 版本标记来自已通过并合入的记录。真实订阅、钥匙串、桌面注入与系统保存对话框另做人工验收。[已验证版本](docs/t3-compatibility.json) · [兼容检查记录](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml)

三个安装目标共用[界面运行时](src/runtime/)和[T3 数据适配器](src/adapters/)。[构建脚本](scripts/build.mjs)生成 `dist/`，无需安装第三方 npm 依赖。修改运行时后提交相应的分发文件。完整浏览器测试使用 Microsoft Edge。

```sh
npm run check
node --test .github/compat/compatibility.test.mjs
```

**卸载**桌面版时，如果启用了遥测拦截，先在隐私设置中关闭以恢复原值，再运行 `node bin/irisrail.mjs disable`，并在 T3 的已授权客户端中撤销 IrisRail。Edge 和用户脚本可以在对应管理器移除后刷新 T3。更多命令见 [CLI](bin/irisrail.mjs)。

源码采用 [MIT 许可](LICENSE)。T3 Code 与各模型提供方的名称、标识归各自权利人所有，仅用于识别产品与执行方。
