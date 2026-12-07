<h1 align="center"><img src="docs/images/overview/irisrail.png" width="48" height="48" align="absmiddle" alt=""> IrisRail</h1>

<p align="center">T3 Code 的非官方插件。在父会话里跟进子任务，在模型选择器旁查看额度、缓存和输出速度。</p>

<p align="center"><a href="#macos-桌面版">安装桌面版</a> · <a href="#edge-扩展">Edge 扩展</a> · <a href="#用户脚本">用户脚本</a><br><sub><a href="docs/guide/zh-CN.md">图解指南</a> · <a href="README_EN.md" lang="en">English</a></sub></p>

<picture>
  <source media="(max-width: 600px)" srcset="docs/images/overview/zh-dark-sidebar.webp">
  <img src="docs/images/overview/zh-dark.webp" alt="潮汐图鉴的父会话列出三个子任务：地图图例在等审批，海岸步道正在绘制，潮时表已经完成。">
</picture>

[正式版 v1.2.7](https://github.com/dechaosong/IrisRail/releases/tag/v1.2.7) · 已验证的 T3 Code 正式版 <!-- t3-stable -->`0.1.14`<!-- /t3-stable --> · [MIT 许可](LICENSE)

## 主要功能

### 在父会话处理子任务

同时开着几条任务时，看父会话就知道哪一条需要你。折叠时显示待审批、运行中和未读失败数。展开后，点一个任务就能在 T3 原生右栏批准操作、读结果或继续对话。主会话和子任务都用淡色标记状态，已完成但还没读的结果会加粗。

### 从一句话开侧聊，带着答案回来

选中回复里的一段文字，在右栏问一个追问。点「添加到对话」，答案引用就进入主会话的草稿。想让两种方案各自往下走，可以创建分支，再从侧栏回到来源会话。

<a href="docs/images/guide/zh/related.png"><img src="docs/images/guide/zh/related.png" width="410" alt="潮汐图鉴的关联聊天同时列出侧聊和雨天备选分支，右键菜单可以把侧聊引用添加到对话。"></a>

### 收起失败回合的过程，自动加载较早轮次

在输入框设置中开启回合折叠后，点击「本轮失败」或「本轮已停止」，就能收起这一轮的工具调用、进度和已恢复的重试，仍可看到最终错误。长会话还可以自动加载更早的轮次。两个开关默认关闭。[会话过程设置](docs/guide/zh-CN.md#会话过程)

### 看这一轮跑得多快，整个会话花了多少

模型旁显示额度、输入缓存命中率和最近 5 秒的输出速度。点开明细可以看上下文还剩多少、近 3 分钟的速度走势，以及父会话关联的子任务合计用了多少 token。如果想看单条回答，可以在设置里开启回答用量，点回答时间左边的 token 数查看本轮明细。打开子任务或侧聊，右栏显示那个会话自己的读数。[读懂用量和速度](docs/guide/zh-CN.md#用量与速度)

<a href="docs/images/guide/zh/composer.png"><img src="docs/images/guide/zh/composer.png" width="660" alt="模型选择器旁显示每周剩余额度、输入缓存命中率和输出速度。"></a>

### 在一个地方查看多个账号的额度

在配对的 Mac 上，任意会话都能打开账号总览。分别看 Codex 的 5 小时与每周额度何时重置，也能比较 Antigravity 的 Gemini 和 Claude / GPT 模型池。用量明细在可用点数上方显示 Codex 重置卡数量，开启「显示重置时间」后，账号总览还会列出每张卡已知的本地到期时间。只想查一个账号时，可单独刷新它。[额度来源与预测口径](docs/guide/zh-CN.md#跨账号额度)

<a href="docs/images/guide/zh/accounts.png"><img src="docs/images/guide/zh/accounts.png" width="620" alt="设置页按账号和模型池列出 5 小时与每周额度，以及各自的重置时间。"></a>

### 把常用操作放在会话行尾

把归档、标为未读、创建分支或导出 Markdown 中最常用的操作放到行尾，最多三个。拖动会话左侧手柄即可调整顺序。状态底色和左侧亮条可以分别开关。按项目浏览时，可开启「突出显示项目标题」，用暖石灰底色和半粗体区分项目。桌面版还支持撤销刚才的归档。[会话操作与预设](docs/guide/zh-CN.md#设置与会话操作)

### 用默认浏览器打开 HTML 和网页

在 macOS 桌面版，右键消息里的 HTML 文件、网页链接，或右栏的 HTML 文件标签、网页标签，选择 **在外部浏览器中打开**。配对的 Mac 会从原位置打开本地 HTML，保留相对路径引用的样式、脚本和图片。右键后台标签时，当前标签保持选中。此功能默认开启。[右键菜单与开关](docs/guide/zh-CN.md#用默认浏览器打开-html-和网页)

## 安装

桌面版、Edge 扩展和用户脚本共用同一套侧栏与输入框。需要跨账号查询、桌面热更新或本机维护时，选 macOS 桌面版。浏览器版读取当前 T3 站点提供的用量。

### macOS 桌面版

准备 Git、Node.js **22.13 或更高版本**，并确认 T3 已安装到 `/Applications/T3 Code (Beta).app`。在准备长期保留插件的目录执行以下命令。[下载 T3 Code](https://github.com/pingdotgg/t3code/releases)

```sh
git clone --depth 1 --branch v1.2.7 https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
```

打开任意 T3 会话，点模型旁的用量即可查看明细。以后照常打开 T3。若窗口需要重新打开才能接入，IrisRail 每次启动 T3 最多自动提示一次。选「稍后」可继续工作，准备好时按 `⌘ 空格` 搜索 **IrisRail**。[检查连接与恢复](docs/guide/zh-CN.md#更新恢复与卸载)

### Edge 扩展

下载并解压 [Edge 扩展包](https://github.com/dechaosong/IrisRail/releases/download/v1.2.7/irisrail-edge-v1.2.7.zip)。打开 `edge://extensions`，开启「开发人员模式」，点「加载解压缩的扩展」，选择含 `manifest.json` 的目录，然后刷新 T3。

### 用户脚本

将 [irisrail.user.js](https://github.com/dechaosong/IrisRail/releases/download/v1.2.7/irisrail.user.js) 导入 Tampermonkey 或 Violentmonkey，再刷新 T3。两种浏览器安装方式默认支持 `https://app.t3.codes` 及本机 HTTP 页面 `localhost`、`127.0.0.1`。[自托管站点配置](docs/guide/zh-CN.md#浏览器与自托管)

## 设置与隐私

从 **T3 设置 → 外观 → IrisRail** 或用量明细里的齿轮打开设置。新装默认「完整增强」。可以切到「专注极简」或「静默省电」，也可以单独调整行尾快捷操作、状态底色和右栏用量。[预设、会话整理与 Markdown 导出](docs/guide/zh-CN.md#设置与会话操作)

模型调用和登录由 T3 与所选提供方处理。IrisRail 自身不采集遥测。浏览器复用当前站点的登录态，macOS 守护进程通过回环地址连接本机 T3，配对凭据保存在钥匙串。桌面接入会打开一个同一 macOS 用户下的其他进程也可能访问的本机调试端口。[数据流、权限与清理](docs/guide/zh-CN.md#数据与权限)

## 开发与兼容

三个安装目标共用 [UI 运行时](src/runtime/) 和 [T3 数据适配器](src/adapters/)。[macOS 守护进程](src/desktop/) 负责窗口接入、配对和本机额度查询。在仓库运行 `npm run check` 即可构建分发文件并执行测试，浏览器测试使用 Microsoft Edge。

项目跟踪 T3 正式版和编排协议 `v2`。发现新版本后，每日兼容检查会校验官方 macOS arm64 包，在隔离宿主中验证会话历史、原生菜单、右栏、草稿模型、未读标记、用量和 Markdown 导出。检查还会右键后台 HTML 标签，用 T3 返回的地址读取原文件并核对内容。[兼容记录](docs/t3-compatibility.json) · [检查结果](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml) · [报告问题](https://github.com/dechaosong/IrisRail/issues)
