# IrisRail

IrisRail 0.3.0 在 T3 Code 输入框旁显示当前账号的订阅额度、上下文占用和输出速度，在侧栏提供快捷归档、耗时和收藏。桌面、Edge MV3 和 Userscript 共用同一个界面运行时，跟随 T3 的字体和深浅色主题。适配基线为 T3 Code Beta 0.1.13，协议版本为 2。

## 安装与启用

需要 Node.js 22.13 或更高版本。项目没有 npm 依赖，仓库已包含分发产物。在 macOS 上运行：

```sh
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

`enable` 安装并启动当前用户的登录项。守护优先恢复有效授权，需要新授权时调用官方 `t3 pair`。多个桌面窗口和 CLI 同时请求配对会共用一次授权交换。登录项使用当前 Node 与 CLI 的绝对路径，移动项目后请重新执行 `enable`。T3 服务启动后，可在设置的「本机连接」中点击「一键连接本机 T3 环境」。守护在线时，`status` 显示主窗口数量、连接的环境和配额源状态。守护离线时，该命令显示 T3 进程是否运行。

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

- 仪表位于模型选择器与语音、停止或发送按钮之间。宽窗可显示 `5h 63% · 周 43% · 缓存 84.4% · 58 tok/s · ◔ 35%`。宽度收紧时依次收起输出速度、缓存和 5h 窗口，最后保留上下文环或主配额窗口，给宿主按钮留出空间。
- 点击仪表查看额度重置时间、点数及当前对话的 token 构成。上下文用 `488k / 1,049k tokens` 等紧凑格式表示，悬停可见精确值。占用达到 65% 时，「填入 /compact」可把命令放入空白输入框，完成后由用户发送。输出速度按主回合输出 token 数除以耗时计算，运行中的增量估算带 `≈`。
- 明细右上角可刷新当前账号或打开设置。Settings → Appearance 底部提供同一套配置。完整增强默认开启 TPS，静默省电按需刷新。升级时沿用原有收藏和显示偏好，移除旧预算，TPS 按当前预设初始化。
- 收藏位于侧栏会话滚动区上方，支持折叠、跳转、拖拽和按钮调序。宿主已有运行时长时，侧栏只显示一份。只显示「运行中」时补充秒级计时。会话完成后显示本轮总耗时。「隐藏本机设备名」只折叠本机卡片上的设备图标和名称。
- 在配对的桌面环境中，点击卡片或文件夹会话的归档图标会直接派发一次归档，遵循 T3 的归档确认开关。成功后可撤销。归档当前会话后优先转到原项目草稿，其次使用同项目相邻会话或新建入口。操作期间已切换页面时保留用户的位置。运行中的会话不可归档。

## 套餐配额

配额跟随输入框中当前选择的账号和模型，适用于新草稿以及切换模型后尚未发消息的会话。底部可双显 5h 和周额度，或仅显示主窗口。默认显示剩余百分比，可切为已用百分比。剩余 20% 及以下显示琥珀色，5% 及以下显示红色。

- **Codex** 使用已登录 ChatGPT 实例的官方窗口。宿主缺少窗口或点数时，守护通过该实例的 `codex app-server` 读取账号与限额。能核对的账号身份必须一致，冲突时提供官方用量入口。自定义模型供应商、端点和 API Key 实例显示为代理账号。
- **Antigravity** 通过 T3 托管的 CLI 和当前实例专属的 `--gemini_dir` 查询 `/usage`。Gemini 与 Orchestrator 使用 Gemini 池，模型名以 `claude` 或 `gpt` 开头时切换到 Claude / GPT 池。明细同时列出同账号另一池的余量。
- **刷新** 按环境和实例合并并发查询。有效读数缓存 90 秒，失败退避 20 秒。后台刷新期间显示带时间标记的上次成功读数，完成后通知已打开的桌面窗口。「套餐配额」页也可查看各账号状态或立即刷新。

其他已绑定实例的窗口可由 T3 的用量提供方或自定义 HTTP 源提供。会话缓存命中率取累计缓存读取除以累计总输入。

## HTTP 配额源与授权

在「套餐配额」中展开「自定义 HTTP 配额源（高级）」并保存完整的 HTTP(S) 地址。留空并保存可停用。守护验证上游的 HTTP Quota Source v1 响应，可在 T3 的 Settings → Providers → Usage providers 添加 `http://127.0.0.1:47331/quota.json`。以下响应为单个账号提供周额度。

```json
{"version":1,"accounts":[{"id":"work","label":"工作账户","providerInstanceId":"work-codex","windows":[
  {"id":"week","label":"Weekly","kind":"weekly","usedPercent":41,"resetsAt":"2026-12-01T00:00:00Z"}
]}]}
```

独立服务仍支持 `irisrail quota-server --config ./quota.json --port 47332`，配置也可指定 `stateFile` 或本机采集模块 `provider`。`IRISRAIL_MANAGEMENT_KEY` 可保护兼容 GET 端点 `/quota.json` 和 `/healthz`。配额 JSON 须小于 1 MiB。

官方 `t3 pair` 请求 `orchestration:read`、`orchestration:operate` 和 `diagnostics:read`。守护核对本机回环环境、协议、授权范围和过期时间，并持有 Keychain 中的授权。每次创建文档均重新验证顶层主框架，在专属隔离世界下发短期窗口凭据。管理端同时验证 Host、桌面 Origin 和窗口请求头，写入只接收 JSON。CLI 通过用户私有 Unix socket 工作。外部 HTTP 源地址保存在用户专属的 IrisRail 应用支持目录中，界面仅回显源站。

## Web 与构建

Edge 在 `edge://extensions` 中加载 `dist/edge-mv3/`，自托管站点可从扩展选项单独授权。Userscript 使用 `dist/irisrail.user.js`。Web 窗口从同源 T3 读取会话快照和宿主提供的配额。实例 CLI 探针和一键配对由已授权的本机桌面守护提供。

```sh
npm run check
npm pack
```

构建生成 `dist/ui-runtime.js`、`dist/edge-mv3/` 和 `dist/irisrail.user.js`。测试使用合成 T3 页面和服务、内存授权存储、临时 Unix socket 和独立的 Edge 配置目录。浏览器测试通过管道向单独启动的 Edge 发送鼠标和键盘输入。扩展的站点授权操作使用模拟的 MV3 API。`npm run check` 需要真实的 Microsoft Edge 可执行文件，默认使用 macOS 的安装路径，可用 `IRISRAIL_TEST_EDGE` 指定路径。
