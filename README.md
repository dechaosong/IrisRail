# IrisRail

IrisRail 0.1.0 为 T3 Code 的会话侧栏和输入框补充状态、耗时、收藏和用量信息。桌面注入、Edge 扩展和 Userscript 共用一个无依赖 JavaScript 运行时。原生主题和 HTTP 配额服务也可以独立使用。

## 七项功能

| 功能 | 使用方式 |
| --- | --- |
| 会话状态 | 侧栏用色条区分等待审批、等待输入、运行中、失败和完成未读。空闲行使用原始底色。 |
| 耗时徽章 | 运行中的行共用一只秒钟，结束后显示本次运行的起止时间差。没有运行任务时秒钟停止。 |
| 悬浮操作 | 指向或聚焦会话行即可收藏或归档。配对后可一键归档和撤销。运行中的会话禁用归档。 |
| T3 原生排序 | ↑ / ↓ 更新原生置顶区或允许手排的 Active 区。启用 Working 时，Active 区交由 T3 排序。Boring sidebar 的项目文件夹使用 T3 自己的顺序。 |
| 收藏导轨 | 点 ★ 后在侧栏底部展开收藏。支持跨环境、拖拽、按钮调序和点击跳转。折叠的会话通过 T3 路由打开。 |
| 输入框用量条 | 查看当前会话的上下文、同一 Provider 实例的会话与周额度、重置倒计时，以及可选的单轮输出 TPM。点开可看精确计数并逐项开关。 |
| HTTP 配额源 | 将本地 JSON 或采集模块接入 T3 的 Usage providers，按 `providerInstanceId` 绑定到对应会话。 |

## 架构

```mermaid
flowchart LR
  Desktop[macOS CLI · 已启用调试的主窗口] --> UI[共用 UI 运行时]
  Edge[Edge MV3 · 内容脚本] --> UI
  Script[Userscript] --> UI
  Cache[同源 IndexedDB 只读快照] --> Adapter[按环境与会话隔离的适配层]
  HTTP[T3 Web 同源 HTTP · 协议 2] --> Adapter
  Pair[用户单独配对的环境] <--> Adapter
  Adapter --> UI
  UI --> Rows[原生行属性与 CSS 伪元素]
  UI --> Root[body 下的独立根节点]
  Root --> Nav[T3 原生行 / 路由 / 已授权命令]
  Quota[本地 HTTP Quota Source] --> T3[T3 服务端 Usage providers]
  T3 --> Cache
```

## 构建

使用 Node.js 22.13 或以上版本，在仓库根目录运行。项目没有 npm 依赖。

```sh
npm run build
npm test
node bin/irisrail.mjs --help
```

`npm run check` 连续执行构建和测试。构建产物在 `dist/`。运行 `npm pack` 可生成包含 CLI、三端产物、源码和测试的 `irisrail-0.1.0.tgz`。如果机器只有随桌面应用分发的 Electron，也可以把它作为 Node 运行。

```sh
T3_NODE='/Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)'
ELECTRON_RUN_AS_NODE=1 "$T3_NODE" scripts/build.mjs
ELECTRON_RUN_AS_NODE=1 "$T3_NODE" --test test/*.test.mjs
```

## macOS 桌面

```sh
node bin/irisrail.mjs status
node bin/irisrail.mjs launch
node bin/irisrail.mjs attach
```

`launch` 用 `open -a "/Applications/T3 Code (Beta).app" --args --remote-debugging-port=0` 请求启动。若 T3 已在运行且没有调试端口，先保存工作、用 `⌘Q` 正常退出，再执行 `launch`。`attach` 在原页面生效，重复执行会复用现有根节点。重新载入窗口后可再次执行。

`status` 输出安装、进程、CDP 和配额服务状态。`detected` 表示已检测到应用，`window-found` 表示已验证主窗口，`hud-ready` 表示主窗口已有 IrisRail 运行时。CLI 只读取 Electron 配置目录的 `DevToolsActivePort`，核对回环端口、浏览器实例标识、目标类型、页面来源和顶层窗口身份。Preview、PiP、认证弹窗和 iframe 均不属于注入目标。

如需使用 macOS 登录项，可先检查生成的 plist。模板每 30 秒尝试向已打开的主窗口附加一次。写入现有文件会提示冲突。

```sh
node bin/irisrail.mjs daemon render-plist
node bin/irisrail.mjs daemon render-plist --output ./irisrail-agent.plist
```

## Edge MV3

1. 打开 `edge://extensions`，启用开发人员模式。
2. 选择「加载解压缩的扩展」，指定 `dist/edge-mv3/`。
3. 打开或刷新 T3 页面。内置站点为 `https://app.t3.codes`、`http://localhost` 和 `http://127.0.0.1`。
4. 自托管部署可在扩展选项中添加确切的站点。Edge 授予该协议和主机下全部端口的访问权。可在同一页撤除。

内容脚本在隔离世界运行。主世界桥只接收环境与会话标识，负责调用 T3 路由。扩展不申请 Cookie、调试器或浏览历史权限。

## Userscript

在支持 UserScript 的管理器中新建脚本，导入 `dist/irisrail.user.js`，启用后刷新 T3。自托管地址可在脚本管理器的「用户匹配」里添加，例如 `https://t3.example.org/*`。脚本使用 `@grant none`，仅挂载到顶层 T3 页面。同一页面启用多个加载方式时，最先建立的运行时负责该窗口。

## 原生主题

```sh
node bin/irisrail.mjs theme install
node bin/irisrail.mjs theme print
t3 theme set irisrail
```

默认安装到 T3 服务所在机器的 `~/.t3/userdata/themes/irisrail.json`。自定义状态目录时传 `--dir /path/to/themes`。主题提供配色、选中行与输入框轮廓。动态信息由三种运行时入口之一提供。移除前可先切回内置主题。

```sh
t3 theme set t3-chat
node bin/irisrail.mjs theme uninstall
```

## 环境配对

在目标 T3 环境运行下面的命令。`node bin/irisrail.mjs pair-guide` 也可显示指引。

```sh
t3 pair --scope orchestration:read --scope orchestration:operate --label "IrisRail"
```

打开该环境的会话，点击输入框旁的齿轮，展开「环境配对」，填写服务源地址和这一次签发的配对码。若得到 `/pair#token=…` 链接，分别填写源地址和解码后的 `token` 值。远端使用 HTTPS，本机回环地址也支持 HTTP。

IrisRail 先核对环境标识和协议，再向该源的 `/oauth/token` 交换专用授权。读写操作按环境隔离。写命令通过 `/api/auth/websocket-ticket` 签发的独立连接发送。配对码和访问凭据仅保留在当前窗口内存，刷新后需重新配对。窗口中的「断开配对」停止使用此连接，服务端可在 T3 的 Access 设置中撤销客户端。

未配对时，桌面与托管 Web 可从本地缓存展示数据，自托管 Web 还可用该源已有的浏览器会话读取 HTTP 快照。归档当前会话时，如果侧栏没有绑定原项目的草稿按钮，IrisRail 通过 T3 原生命令归档，由 T3 保存项目并处理撤销和草稿跳转。能确认命令面板快捷键及归档项时可一键完成。快捷键冲突或菜单版本不同，桌面端会展示原生菜单供选择。归档其他会话可使用配对连接，Web 端也可触发原生菜单项。配对后的 ↑ / ↓ 可写入原生顺序，★ 的顺序始终存于本机。

## HTTP Quota Source v1

将下面的示例保存为 `quota.json`，把 `providerInstanceId` 换成 T3 中的实际实例标识。缺少重置时间时省略 `resetsAt`。

```json
{
  "version": 1,
  "accounts": [{
    "id": "work",
    "label": "工作账户",
    "providerInstanceId": "work-codex",
    "windows": [
      { "id": "5h", "label": "5h", "kind": "session", "usedPercent": 26.5 },
      { "id": "week", "label": "Weekly", "kind": "weekly", "usedPercent": 61, "resetsAt": "2026-12-01T00:00:00Z" }
    ]
  }]
}
```

```sh
node bin/irisrail.mjs quota-server --config ./quota.json --port 47331
```

在 T3 的 **Settings → Providers → Usage providers → Add HTTP source** 添加 `http://127.0.0.1:47331/quota.json`。请求由 T3 服务端发起，配额服务应运行在该服务端所在机器。若已通过环境变量 `IRISRAIL_MANAGEMENT_KEY` 或 `--management-key` 配置管理密钥，在 T3 来源表单填写同一个值。`GET /healthz` 返回服务健康状态；启用密钥时两个端点都要求 Bearer 认证。

`--config` 支持直接使用 v1 响应、`{"stateFile":"./state.json"}` 或 `{"provider":"./collector.mjs"}`。相对路径以配置文件所在目录为基准。每次 GET 重新读取状态，采集模块按文件修改时间重新加载。自定义模块以服务进程的本机权限运行。下例从一个显式配置的上游读取 v1 JSON。

```js
export async function collect({ fetchQuotaJson }) {
  return fetchQuotaJson(process.env.QUOTA_SOURCE_URL);
}
```

`fetchQuotaJson` 拒绝重定向并按实际字节限制输入。服务仅监听 IPv4 回环地址，只提供上述两个 GET 路径。服务对成功响应执行严格的小于 1,048,576 字节限制。无配置时返回空账户数组；来源不可用、结构错误或超过上限时 `/quota.json` 返回 503。

| 配置字段 | 约束 |
| --- | --- |
| `version`、`accounts` | 数值 `1` 和账户数组 |
| 账户 `id`、`label`、`windows` | 两个非空字符串和窗口数组 |
| `providerInstanceId` | 可选，1–64 位，英文字母开头，后续接受字母、数字、下划线和短横线 |
| 窗口 `id`、`label`、`kind` | 名称非空，类型为 `session`、`weekly`、`monthly` 或 `other` |
| `usedPercent`、`resetsAt` | 前者为 0 到 100 的有限数字，后者可选，使用以 `Z` 结尾的有效 UTC 日期时间 |

## 用量、设置与兼容范围

- **上下文**取当前 Provider 会话的最新用量。有效上限存在时显示 `usedTokens / maxTokens` 百分比。晚于用量上报的已完成压缩采用 `afterTokenCount`。缺失值显示 `—`。
- **配额**同时读取当前实例的 `usageLimits.windows` 和精确绑定该实例的 `quotaAccounts`。模型专属窗口也按当前模型筛选。HUD 优先显示 5 小时和周窗口，明细保留所有匹配项。重置倒计时按分钟通过 CSS 阶梯动画推进，空闲页面无需启动 JavaScript 秒钟。
- **输出 TPM** 的精确值为主 Agent 的完整单轮 `outputTokens × 60 / 实际秒数`。流式计数递增时显示 `≈`。更换环境、会话或 turn，或计数回退都会清空估算基线。
- **缓存与同步**支持 `t3code:connection-runtime` v5，读取 `shell` v3、`thread` v5 和 `server-config` v1。缓存首帧带 `cached` 来源标记。HTTP 使用协议 2；配对流支持恢复游标、同步完成及要求重新获取快照。回包与订阅只对发起它们的会话有效。
- **存储**中，`irisrail.starred.v1` 保存有序的完整会话键和标题，`irisrail.rail.open.v1` 保存展开状态，`irisrail.settings.v1` 保存显示选项。作用域为浏览器配置与页面源。齿轮可分别控制状态色、耗时、悬浮操作、原生排序、导轨、HUD、上下文、额度和 TPM；隐藏 HUD 后仍可用齿轮恢复。
- **原生偏好**从 Web 客户端设置和已渲染的 T3 设置开关读取。桌面端若尚未显示过这些偏好，归档会先确认，Active 区沿用 Working 开启的保护。打开一次 T3 的 Threads 设置即可读取当前开关。
- **适配基线**为 `pingdotgg/t3code` 的 `v0.1.13`（`bc0f04da94f6`）。选择器、路由、快照和命令集中在 `src/adapters/`，桌面窗口识别在 `src/desktop/window-policy.mjs`。数据库或记录版本变化时跳过不兼容缓存。独立根节点与 React 的 `#root` 同级；行内不插入子节点，FLIP 离场克隆不参与定位或计时。

`node --test test/*.test.mjs` 使用合成记录、临时文件和回环服务。安装 Microsoft Edge 的机器还会用一次性配置运行真实 DOM 测试；自定义 Edge 可执行文件路径可通过 `IRISRAIL_TEST_EDGE` 指定。源码和构建产物使用 MIT 许可证。
