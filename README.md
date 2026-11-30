# IrisRail

**简体中文** | [English](README_EN.md)

![Version 0.8.0](https://img.shields.io/badge/version-0.8.0-315fce)
[![MIT License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
![Node 22.13+](https://img.shields.io/badge/Node-%3E%3D22.13-43853d)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Web-606775)
![T3 baseline Beta 0.1.13](https://img.shields.io/badge/T3%20baseline-Beta%200.1.13-6243ad)

> **T3 Code 非官方社区增强插件 · Unofficial community enhancement for T3 Code.**
> 适配基线为 T3 Code Beta 0.1.13，使用编排协议 2。

IrisRail 在模型选择器旁显示会话和账号用量，并把常用操作放到 T3 侧栏。桌面端、Edge MV3 和 Userscript 共用一个界面运行时，跟随 T3 的浅色与深色主题。

## 功能与平台

| 功能 | macOS 桌面守护 | Edge MV3 | Userscript |
| --- | --- | --- | --- |
| 会话状态、耗时、快捷操作与抽屉 | ✓ | ✓ | ✓ |
| 上下文、缓存命中率与流式 TPS | ✓ | ✓ | ✓ |
| 在 T3 原生右栏打开关联会话 | ✓ | ✓ | 宿主导航可用时支持 |
| T3 同源配额 | ✓ | ✓ | ✓ |
| 本机 Codex、Antigravity 额度探测与磁盘缓存 | ✓ | | |
| 从侧栏创建聊天分支 | 已配对时支持 | 同源会话允许操作时支持 | 同源会话允许操作时支持 |
| 划词在侧边聊天中提问 | 已配对时支持 | 同源会话允许操作时支持 | 同源会话允许操作时支持 |
| Markdown 导出、中英切换 | ✓ | ✓ | ✓ |
| 遥测拦截、CLI 更新开关、安全检视与数据库维护 | ✓ | | |
| 后台通知 | ✓ | 需浏览器授权 | 需浏览器授权 |

Edge MV3 和 Userscript 支持可运行相应浏览器或脚本管理器的平台。桌面守护目前支持 macOS。

### 输入框底部仪表栏

仪表栏显示额度、缓存命中率、输出速度和上下文占用。新草稿从 **◔ 0%** 开始。空间收紧时，依次收起输出速度、缓存和次要额度窗口，给 T3 按钮留出空间。

- **双池额度与上次读数。** Codex 跟随当前 ChatGPT 订阅实例。配置多个 Antigravity 账号时，仪表栏显示当前 T3 实例的额度，并按所用模型选择 Gemini 或 Claude/GPT 池。打开明细可查看该账号的两个池。「底栏限额周期」可选「5h + 周」「仅周限额」或「自动预警」。仅周限额在没有周窗口时回退到 5h，自动预警显示剩余比例更低的窗口。守护或刷新暂时不可用时保留脱敏的最近读数，底栏用琥珀色圆点标记过期配额，明细显示读数时间及重试入口。
- **流式 TPS 和近期吞吐。** 有官方流式计数时用 token 增量估算，否则从可见会话正文估算，读数带 **≈**。回合结束后按官方输出 token 和耗时计算均值。明细折线显示最多 12 个已完成的主回合及可用的当前流式点。悬停可查对应轮次的吞吐和输出 token。
- **上下文与缓存。** 440px 的明细在常规桌面窗口中一屏展示上下文构成、四格累计 Token、会话概览、吞吐折线和并排的 5h / 周配额卡片。上下文用量条静态显示，读数变化时直接更新分段宽度。悬停分段或图例时，两者同步高亮，精确用量和占比显示在图例下方的固定位置。灰色虚线标记 65% 压缩参考，玫瑰红实线标记自动压缩阈值，默认 80%。达到两条线中较低的一条时，即可点「填入 /compact」将命令填入空白输入框，再自行发送。运行中的主会话以至少 1.5 秒的间隔轻量刷新详情。
- **会话概览。** 当前模型、缓存命中与关联子任务用量各占一行，读数和吞吐速率右对齐。打开明细后同时最多查询四条，汇总所有关联执行子任务的 Token 与按输入加权的缓存命中率。汇总中显示「正在汇总…」，已有用量的任务数可在悬停提示中查看。

### 侧栏与侧边聊天

- 在 **会话侧栏 → 更多会话操作 (⋯)** 中，分别选择拖动排序、归档、标为未读或导出 Markdown。悬停或聚焦有可用操作的会话行会显示 **⋯**，把指针移到 **⋯** 上或用键盘激活它即可展开按钮。关闭总开关会同时隐藏行内按钮和 IrisRail 添加的右键菜单项。
- 右键侧栏里的一条会话，选择 **创建聊天分支**，即可在主区打开独立聊天。分支继承这条会话最近一个已完成且有检查点的回合，原任务可以继续运行。如果首轮仍在执行，请等首个检查点生成后再分支。已安装 `$branch-return` 时，可在分支中手动调用它，把新结论回传给来源会话。
- 完整增强默认启用总开关和拖动排序，专注极简和静默省电默认关闭这两项。支持手动排序的分区可拖过首行顶部或末行底部，靠近侧栏边缘时自动滚动，也可在手柄上按 **Alt+↑/↓**。
- 分支图标胶囊显示关联会话数量，点击展开正式委派任务和侧聊。默认预览最新一条活跃子任务，全部完成后自动收起，也可设置为始终手动展开。普通点击在 T3 原生右栏打开，**⌘/Ctrl+点击**或中键可在主区全宽打开。
- 在主会话中选中 2–1600 个字符。松开鼠标或用键盘完成选区后，**在侧边聊天中提问** 出现一次。支持原生「引用」的文本会把两个按钮并排显示。点击后，IrisRail 会把引文追加到当前已打开的侧聊，或创建侧聊并聚焦输入框。
- 会话色条标记运行、审批、输入或计划确认、失败及已完成未读。后台提醒可通知需要处理或刚刚完成的会话，并避开 T3 已覆盖的提醒。
- 归档遵循 T3 的确认设置。配对环境归档后，顶部提示保留八秒撤销时间，悬停或聚焦时暂停计时。

## 安装、启用与卸载

克隆项目即可取得分发产物。CLI 与本地开发需要 **Node.js 22.13+**。

```sh
git clone https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

macOS 上，`enable` 安装当前用户的 LaunchAgent 并启动守护。需要新授权时会使用官方 `t3 pair`，也可在「本机连接」里发起。T3 未开启本机调试时会提示重新打开，确认前请保存工作。移动项目或 Node 可执行文件后，重新运行 `enable` 更新安装路径。

- 安装 **Edge 扩展**时打开 `edge://extensions`，启用开发人员模式，加载解压缩目录 `dist/edge-mv3/`。自托管站点可在扩展选项里授权。
- 安装 **Userscript** 时，在脚本管理器中导入 `dist/irisrail.user.js`。使用自托管地址时可调整 `@match`。
- **卸载**时，macOS 运行 `node bin/irisrail.mjs disable`，在 T3 的 **Settings → Access** 撤销 IrisRail 配对。浏览器端在扩展或脚本管理器中移除后刷新 T3。

### 从旧版升级

在原安装目录的 `main` 分支运行 `git pull --ff-only origin main`。仓库已包含构建产物，按安装方式重新加载即可。

- **macOS 桌面守护**　运行 `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"` 重启已安装的守护。待守护就绪后，运行 `node bin/irisrail.mjs status`，确认 `version` 为 `0.8.0`、`daemon` 为 `ready`。
- **Edge 扩展**　在 `edge://extensions` 中点 IrisRail 的「重新加载」，再刷新 T3 页面。
- **Userscript**　在脚本管理器中重新导入 `dist/irisrail.user.js` 以更新现有脚本，再刷新 T3 页面。

### CLI 命令

在仓库里使用 `node bin/irisrail.mjs`，也可使用已安装的 `irisrail` 命令。

| 命令 | 用途 |
| --- | --- |
| `irisrail enable` | 安装并启动当前用户的 macOS 登录项，配对本机 T3。 |
| `irisrail disable` | 停止并移除登录项。 |
| `irisrail status` | 查看守护、窗口、连接和配额源状态。 |
| `irisrail daemon [--port PORT]` | 前台运行守护，端口默认为 47331。 |
| `irisrail daemon render-plist [--output FILE]` | 打印 macOS 登录项配置或写入指定的新文件。 |
| `irisrail launch` | 在 T3 已退出时，用本机回环调试端口打开 T3。 |
| `irisrail attach` | 为已验证的调试主窗口加载当前文档的界面。 |
| `irisrail quota-server [--port PORT] [--config FILE] [--management-key KEY]` | 独立提供 HTTP 配额，端口默认为 47331。 |
| `irisrail --version` | 显示版本。 |
| `irisrail --help`、`irisrail -h` | 显示帮助。 |

## 设置

从用量明细的齿轮或 **T3 Settings → Appearance** 打开设置。先选择「完整增强」「专注极简」或「静默省电」，再按需调整。偏好保存在 `irisrail.settings.v1`。在设置标题栏选择 **Auto / 中文 / EN** 可立即切换所有 IrisRail 文案，Auto 跟随 T3 页面语言。

| 分类 | 设置 |
| --- | --- |
| 输入框底部 | 仪表栏、套餐配额、上下文、TPS、缓存命中率。 |
| 会话侧栏 | 状态色条、更多会话操作及四项子开关、子任务展开方式、后台提醒、本机设备名。 |
| 静息会话时间 | 上次运行总耗时、默认相对时间、隐藏。完整增强默认显示耗时，其余两种预设默认显示相对时间。T3 继续显示运行中计时和未读徽章，抽屉保留各条目的耗时。 |
| 套餐配额 | 剩余或已用百分比、底栏限额周期、按账号刷新、自定义 HTTP 源。 |
| 本机连接 | 守护、主窗口、T3 配对和配额源状态。 |
| 隐私与宿主 | 遥测拦截、CLI 自动更新检查、连接审计、历史残留清理与空间压缩。 |

### 隐私、维护和导出

- **遥测与 CLI 更新。** 宿主开关默认随 T3，手动启用后「拦截 T3 遥测」阻止已连接桌面窗口访问 `ingest.t3.codes` 及其子域，并为以后启动的 T3 配置退出遥测环境变量。「关闭后台 CLI 更新检查」仅更新 T3 `settings.json` 的 `enableProviderUpdateChecks`。
- **连接检视和数据库维护。** 守护检查服务监听地址、外部中继设置及未过期的外部配对。**立即清理并压缩** 先备份到 `~/Library/Application Support/IrisRail/backups/`，保留最近两份，再清除自身没有活跃回合的软删会话明细及已成功或取消的效果队列行。操作保留会话墓碑和事件水位。界面即时显示进度、待清理数和结果。数据库繁忙时，已完成的清理继续生效，空闲时可再次点击回收空间。
- **导出 Markdown。** 所有预设默认关闭，升级时旧版默认开启的导出项也会关闭。在 **会话侧栏 → 更多会话操作 (⋯) → 导出 Markdown** 启用后，可从会话行的 **⋯** 或右键菜单下载。IrisRail 优先读取所选会话的完整历史，保留角色、时间和代码块。若历史暂时无法读取，只有当前打开的会话可改为导出可见消息，界面会提示导出范围。

## 自定义 HTTP 配额源

在已配对桌面的「套餐配额 → 自定义 HTTP 配额源（高级）」输入完整 HTTP(S) 地址，留空保存可停用。IrisRail 校验 **Quota Source v1** JSON 响应。也可在 T3 的 **Settings → Providers → Usage providers** 添加守护提供的 `http://127.0.0.1:47331/quota.json`。

```json
{
  "version": 1,
  "accounts": [{
    "id": "work",
    "label": "工作账户",
    "providerInstanceId": "work-codex",
    "windows": [{
      "id": "week",
      "label": "Weekly",
      "kind": "weekly",
      "usedPercent": 41,
      "resetsAt": "2026-12-01T00:00:00Z"
    }]
  }]
}
```

`kind` 可取 `session`、`weekly`、`monthly`、`other`，百分比范围为 0–100。可选的 `resetsAt` 是 UTC ISO-8601 时间。提供实例级额度时，`providerInstanceId` 应与 T3 实例匹配。响应大小上限为 1 MiB。

独立服务接受配额 JSON 文件，也可用配置指定一个 `stateFile` 或导出 `collect` 的本机 `provider` 模块。可设置 `IRISRAIL_MANAGEMENT_KEY`，通过 bearer token 保护兼容的 GET 端点 `/quota.json` 和 `/healthz`。

## 性能、隐私与安全

- 零第三方 npm 依赖、零 IrisRail 遥测。用修订号长轮询和可见性控制降低后台开销，稳定常驻空闲以 0% CPU 为目标。静默省电模式进一步延后后台刷新。
- 桌面控制服务和调试通信走 `127.0.0.1` 回环。T3、本机供应商 CLI 或主动配置的 HTTP 配额源可能访问外部服务。Web 运行时读取 T3 同源数据。
- 桌面配对授权保存在 macOS 钥匙串。CLI 通过用户私有 Unix socket 控制守护。桌面 HTTP 接口校验 Origin 和已验证主文档的短期窗口凭据。轮换时新旧凭据最多重叠 15 秒，关窗或导航离开会吊销凭据。
- 应用支持目录里的 `quota-cache.json` 权限为 `0600`，保留七天内的额度窗口、套餐、点数与检查时间。按散列查找实例，配对授权留在钥匙串。

## 本地开发与测试

```sh
npm run build
npm run check
git diff --check
```

构建写入 `dist/ui-runtime.js`、`dist/edge-mv3/` 和 `dist/irisrail.user.js`。测试使用合成 T3 服务及页面、临时状态目录和独立配置的无头 Microsoft Edge。如果自动检测找不到 Edge，可用环境变量 `IRISRAIL_TEST_EDGE` 指定可执行文件。

IrisRail 使用 [MIT 许可证](LICENSE)。
