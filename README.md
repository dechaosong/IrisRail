# IrisRail

IrisRail 0.2.0 为 T3 Code 的输入框和会话侧栏补充用量、状态、耗时和收藏。桌面、Edge MV3 和 Userscript 共用同一个运行时，跟随 T3 当前的字体和深浅色主题。适配基线为 T3 Code Beta 0.1.13，协议版本为 2。

## 安装与启用

需要 Node.js 22.13 或更高版本。项目没有 npm 依赖，仓库已包含分发产物。在 macOS 上运行：

```sh
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

`enable` 安装并启动当前用户的登录项。守护优先恢复有效授权，需要新授权时调用官方 `t3 pair`。多个桌面窗口和 CLI 同时请求配对会共用一次授权交换。登录项使用当前 Node 与 CLI 的绝对路径，移动项目后请重新执行 `enable`。若 T3 服务尚未就绪，待它启动后，可在设置的「服务与连接」中点击「一键连接本机 T3 环境」。守护在线时，`status` 显示主窗口数量、连接的环境和配额源状态。守护离线时，该命令显示 T3 进程是否运行。

从 Dock 正常启动的 T3 若尚未开启本机调试，会出现「一键启用 / 暂不」提示。选择启用时请先保存工作，IrisRail 等待 T3 正常退出后重新打开。选择「暂不」会记住这次进程的 PID 和启动时间。已经开启调试的主窗口可原位加载，`⌘R` 后由桌面客户端在新文档建立时自动注册。

```sh
node bin/irisrail.mjs disable
```

`disable` 停止并移除 IrisRail 登录项。如需撤销已签发的授权，请在 T3 的 Settings → Access 中移除 IrisRail。升级自 0.1.0 时，按原顺序使用 `irisrail.starred.v1`，沿用 `irisrail.rail.open.v1` 和 `irisrail.settings.v1`。此前手动选用独立主题的用户，可在 T3 外观页选回喜欢的主题。

| 其他 CLI 命令 | 用途 |
| --- | --- |
| `irisrail daemon [--port PORT]` | 在前台运行守护，默认监听 `127.0.0.1:47331`。 |
| `irisrail daemon render-plist [--output FILE]` | 打印 macOS 登录项配置，或写入指定的新文件。 |
| `irisrail launch` | 在 T3 已退出时，以本机调试端口启动它。 |
| `irisrail attach` | 为已开启调试的桌面主窗口加载当前文档的界面。跨刷新注册和窗口授权由 `daemon` 提供。 |
| `irisrail quota-server [--port PORT] [--config FILE] [--management-key KEY]` | 独立运行 HTTP 配额服务，默认端口为 `47331`。 |
| `irisrail --help`、`irisrail -h`、`irisrail --version` | 查看命令或版本。 |

## 界面

- 仪表位于模型选择器与语音、停止或发送按钮之间。宽窗示例为 `周 59% · 缓存 84.4% · ◔ 35%`。空间收紧时依次收起缓存、额度、最后一项。听写和移动布局优先保留宿主操作。没有有效数据的段自动隐藏。
- 点击仪表查看上下文、缓存和输出拆分、额度来源、重置倒计时以及预算。明细右上角的齿轮可在聊天页直接打开设置。按 Esc 关闭设置时焦点回到齿轮，再按 Esc 回到仪表。也可以点明细外的草稿继续输入。
- Settings → Appearance 底部提供同一套配置。场景预设支持完整增强、专注极简和静默省电。可分别调整仪表、行内操作、收藏、排序、输出 TPM、额度口径和两档滚动预算。
- 收藏位于侧栏会话滚动区上方。空收藏不占空间，支持折叠、点击跳转、拖拽和按钮调序。侧栏状态显示等待审批、等待输入、运行、失败、完成未读和空闲。第一行的耗时在悬停或聚焦时给图标操作让位。
- 归档、撤销和排序沿用 T3 的会话及分区规则。运行中的会话不可归档。可确认原项目草稿入口时由配对连接执行归档，其余情况使用已验证的原生命令面板或上下文菜单。原生手排限于置顶区和允许手排的 Active 区，星标顺序独立保存在本机。

## 额度与预算

每个窗口独立优先使用当前实例、当前模型的官方额度，其次使用 `subscribeServerConfig({ usageLimitSources: true })` 收到的外部账户，再使用守护配置的 HTTP 源。默认「剩余百分比」将服务报告的已用 41% 显示为 `周 59%`，可切为「已用百分比」。上下文环始终表示已占用比例。

当前实例报告 `unsupported` 且某个窗口缺少外部额度时，IrisRail 用 `server.getUsageSummary` 查询本地用量。5h 使用精确小时请求。周窗口固定同一截止时刻，按 UTC 将连续 168h 切成最多三段，边缘按小时，中间按完整日期。T3 返回的账本按环境和 driver 汇总，同一 driver 的多个实例可能共享用量。浮层标明统计范围、覆盖状态和读取时间。

预算默认关闭，完整观测可显示 `7d 2.4M`，实测零显示 `7d 0`。选择 20M 周预算后，同一读数显示 `周 88%`。部分覆盖、缺失或读取失败时在明细中标注状态。缓存率取累计缓存读取除以累计总输入。总输入包含未缓存输入、缓存读取和缓存写入，预算额外计入输出。推理用量已包含在输出中。

## HTTP 配额源与授权

在「额度与预算」填入完整的 HTTP(S) 配额源 URL 后保存。留空并保存可停用。守护验证上游的 HTTP Quota Source v1 响应，可在 T3 的 Settings → Providers → Usage providers 添加 `http://127.0.0.1:47331/quota.json`。T3 从服务端读取该地址。实例示例：

```json
{"version":1,"accounts":[{"id":"work","label":"工作账户","providerInstanceId":"work-codex","windows":[
  {"id":"week","label":"Weekly","kind":"weekly","usedPercent":41,"resetsAt":"2026-12-01T00:00:00Z"}
]}]}
```

独立服务仍支持 `irisrail quota-server --config ./quota.json --port 47332`，配置也可指定 `stateFile` 或本机采集模块 `provider`。`IRISRAIL_MANAGEMENT_KEY` 可保护兼容 GET 端点 `/quota.json` 和 `/healthz`。配额 JSON 须小于 1 MiB。

官方 `t3 pair` 请求 `orchestration:read`、`orchestration:operate` 和 `diagnostics:read`。守护核对本机回环环境、协议、授权范围和过期时间，并持有 Keychain 中的授权。每次创建文档均重新验证顶层主框架，在专属隔离世界下发短期窗口凭据。管理端同时验证 Host、桌面 Origin 和窗口请求头，写入只接收 JSON。CLI 通过用户私有 Unix socket 工作。外部 HTTP 源地址保存在用户专属的 IrisRail 应用支持目录中，界面仅回显源站。

## Web 与构建

Edge 在 `edge://extensions` 中加载 `dist/edge-mv3/`，自托管站点可从扩展选项单独授权。Userscript 使用 `dist/irisrail.user.js`。Web 窗口可读取同源快照，并在 T3 的现有 Web 会话授权下读取配置和用量。桌面一键配对仅供本机桌面主窗口使用。

```sh
npm run check
npm pack
```

构建生成 `dist/ui-runtime.js`、`dist/edge-mv3/` 和 `dist/irisrail.user.js`。测试使用合成 T3 页面和服务、内存授权存储、临时 Unix socket 和独立的 Edge 配置目录。浏览器测试通过管道向单独启动的 Edge 发送鼠标和键盘输入。扩展的站点授权操作使用模拟的 MV3 API。`npm run check` 需要真实的 Microsoft Edge 可执行文件，默认使用 macOS 的安装路径，可用 `IRISRAIL_TEST_EDGE` 指定路径。
