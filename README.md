# IrisRail

**简体中文** | [English](README_EN.md)

![Version 0.7.0](https://img.shields.io/badge/version-0.7.0-315fce)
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
| 主会话划词创建侧栏追问 | 已配对时支持 | | |
| 后台通知 | ✓ | 需浏览器授权 | 需浏览器授权 |

Edge MV3 和 Userscript 支持可运行相应浏览器或脚本管理器的平台。桌面守护目前支持 macOS。

### 输入框底部仪表栏

仪表栏显示额度、缓存命中率、输出速度和上下文占用。新草稿从 **◔ 0%** 开始。空间收紧时，依次收起输出速度、缓存和次要额度窗口，给 T3 按钮留出空间。

- **双池额度与上次读数。** Codex 跟随当前 ChatGPT 订阅实例。Antigravity 根据模型选择 Gemini 或 Claude/GPT 池，明细可查看双池。底栏默认显示主额度窗口，优先周额度，也可同时显示 5h 和周额度。桌面磁盘缓存让首个配额响应直接带上次读数，等待上游查询的时间为 0 ms，后台随后静默更新。
- **流式 TPS 和近期吞吐。** 有官方流式计数时用 token 增量估算，否则从可见会话正文估算，读数带 **≈**。回合结束后按官方输出 token 和耗时计算均值。明细折线显示最多 12 个已完成的主回合及可用的当前流式点。悬停可查对应轮次的吞吐和输出 token。
- **上下文与缓存。** 明细展示 token 数、上下文构成、压缩阈值和累计输入缓存命中率。运行中的主会话以至少 1.5 秒的间隔轻量刷新详情。达到压缩阈值时，可用 **填入 /compact** 将命令填入空白输入框，再自行发送。
- **关联子任务用量。** 打开明细后按需查询前 20 个关联执行子线程，并汇总已有读数的总 token 与按输入 token 加权的缓存命中率。

### 侧栏与追问

- 悬停或聚焦置顶卡片、文件夹行、平铺行，右侧毛玻璃浮层提供拖动、归档和标为未读。标题与项目名保留原有宽度，T3 原生操作仍可点击。支持手动排序的分区可在拖动手柄上按 **Alt+↑/↓**。
- 点 **▸ N** 展开正式委派任务和侧栏追问。普通点击在 T3 原生右栏打开，**⌘/Ctrl+点击**或中键可在主区全宽打开。已配对桌面环境中，选中主会话正文的 2–1600 个字符，点 **💬 侧栏追问**即可新建分支，并将引用填入空白右栏输入框。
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

从用量明细的齿轮或 **T3 Settings → Appearance** 打开设置。先选择「完整增强」「专注极简」或「静默省电」，再按需调整。偏好保存在 `irisrail.settings.v1`。

| 分类 | 设置 |
| --- | --- |
| 输入框底部 | 仪表栏、套餐配额、上下文、TPS、缓存命中率。 |
| 会话侧栏 | 状态色条、快捷操作、手动排序、关联子任务与追问、后台提醒、本机设备名。 |
| 静息会话时间 | 上次运行总耗时、默认相对时间、隐藏。完整增强默认显示耗时，其余两种预设默认显示相对时间。T3 继续显示运行中计时和未读徽章，抽屉保留各条目的耗时。 |
| 套餐配额 | 剩余或已用百分比、单窗口或双窗口、按账号刷新、自定义 HTTP 源。 |
| 本机连接 | 守护、主窗口、T3 配对和配额源状态。 |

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
