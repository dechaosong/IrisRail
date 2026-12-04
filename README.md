<h1 align="center"><img src="docs/images/overview/irisrail.png" width="48" height="48" align="absmiddle" alt=""> IrisRail</h1>

<p align="center">T3 Code 的非官方插件。在父会话里跟进子任务，在模型选择器旁查看额度、缓存和输出速度。</p>

<p align="center"><a href="#macos-桌面版">安装桌面版</a> · <a href="#edge-扩展">Edge 扩展</a> · <a href="#用户脚本">用户脚本</a><br><sub><a href="docs/guide/zh-CN.md">图解指南</a> · <a href="README_EN.md" lang="en">English</a></sub></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/overview/zh-dark-sidebar.webp">
  <source media="(max-width: 600px)" srcset="docs/images/overview/zh-light-sidebar.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview/zh-dark.webp">
  <img src="docs/images/overview/zh-light.webp" alt="潮汐图鉴的父会话列出三个子任务：地图图例在等审批，海岸步道正在绘制，潮时表已经完成。">
</picture>

[正式版 v1.1.1](https://github.com/dechaosong/IrisRail/releases/tag/v1.1.1) · 已验证的 T3 Code 正式版 <!-- t3-stable -->`0.1.13`<!-- /t3-stable --> · [MIT 许可](LICENSE)

## 在 T3 里怎么用

- **找到谁在等你。** 父会话会标出待审批、运行中和未读失败的数量。展开「子任务」，点正在等审批的那一项，就能在 T3 原生右栏处理它。[原生侧栏与启用后的对照](docs/guide/zh-CN.md#子任务)
- **单独问一句，再把答案带回来。** 选中主对话里的一段话发起侧聊。讨论完后点「添加到对话」，引用会出现在父会话的下一条草稿里。想试另一种方案时，也可以从会话行创建分支。[侧聊与分支](docs/guide/zh-CN.md#侧聊与分支)
- **看懂当前会话的用量。** 点输入框旁的数字，查看上下文占用、缓存命中率、输出速度曲线，以及关联子任务合计消耗的 token。在已配对的 Mac 上，还能同时比较多个 Codex 账号与 Antigravity 模型池的剩余额度和重置时间。[用量读数](docs/guide/zh-CN.md#用量与速度) · [跨账号额度](docs/guide/zh-CN.md#跨账号额度)

## 安装

桌面版、Edge 扩展和用户脚本共用同一套侧栏与输入框。需要跨账号查询、桌面热更新或本机维护时，选 macOS 桌面版。浏览器版读取当前 T3 站点提供的用量。

### macOS 桌面版

准备 Git、Node.js **22.13 或更高版本**，并确认 T3 已安装到 `/Applications/T3 Code (Beta).app`。在准备长期保留插件的目录执行以下命令。[下载 T3 Code](https://github.com/pingdotgg/t3code/releases)

```sh
git clone --depth 1 --branch v1.1.1 https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
```

打开任意 T3 会话，点模型旁的用量即可查看明细。以后照常打开 T3。若窗口需要重新打开才能接入，IrisRail 每次启动 T3 最多自动提示一次。选「稍后」可继续工作，准备好时按 `⌘ 空格` 搜索 **IrisRail**。[检查连接与恢复](docs/guide/zh-CN.md#更新恢复与卸载)

### Edge 扩展

下载并解压 [Edge 扩展包](https://github.com/dechaosong/IrisRail/releases/download/v1.1.1/irisrail-edge-v1.1.1.zip)。打开 `edge://extensions`，开启「开发人员模式」，点「加载解压缩的扩展」，选择含 `manifest.json` 的目录，然后刷新 T3。

### 用户脚本

将 [irisrail.user.js](https://github.com/dechaosong/IrisRail/releases/download/v1.1.1/irisrail.user.js) 导入 Tampermonkey 或 Violentmonkey，再刷新 T3。两种浏览器安装方式默认支持 `https://app.t3.codes` 及本机 HTTP 页面 `localhost`、`127.0.0.1`。[自托管站点配置](docs/guide/zh-CN.md#浏览器与自托管)

## 设置与隐私

从 **T3 设置 → 外观 → IrisRail** 或用量明细里的齿轮打开设置。新装默认「完整增强」。可以切到「专注极简」或「静默省电」，也可以单独调整行尾快捷操作、状态底色和右栏用量。[预设、会话整理与 Markdown 导出](docs/guide/zh-CN.md#设置与会话操作)

模型调用和登录由 T3 与所选提供方处理。IrisRail 自身不采集遥测。浏览器复用当前站点的登录态，macOS 守护进程通过回环地址连接本机 T3，配对凭据保存在钥匙串。桌面接入会打开一个同一 macOS 用户下的其他进程也可能访问的本机调试端口。[数据流、权限与清理](docs/guide/zh-CN.md#数据与权限)

## 开发与兼容

三个安装目标共用 [UI 运行时](src/runtime/) 和 [T3 数据适配器](src/adapters/)。[macOS 守护进程](src/desktop/) 负责窗口接入、配对和本机额度查询。在仓库运行 `npm run check` 即可构建分发文件并执行测试，浏览器测试使用 Microsoft Edge。

项目跟踪 T3 正式发布渠道和编排协议 `v2`。每日兼容检查对照官方 macOS arm64 包校验和，在隔离宿主中验证会话历史、右栏、用量与 Markdown 导出。[兼容记录](docs/t3-compatibility.json) · [检查结果](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml) · [报告问题](https://github.com/dechaosong/IrisRail/issues)
