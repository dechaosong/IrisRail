# IrisRail

**简体中文** | [English](README_EN.md)

T3 Code 非官方社区插件，把上下文占用与多账号额度放到输入框旁，把子任务、关联聊天和会话快捷操作收进侧栏。

> `v0.8.0` · [MIT](LICENSE) · T3 Code Beta `0.1.13`（编排协议 `v2`） · macOS（Node.js `22.13+`） / Edge MV3 / Userscript

<img src="docs/images/sidebar-demo.png" alt="IrisRail 侧栏子任务与关联聊天演示界面（虚构示例）" width="420" />

*界面在隔离浏览器中渲染，会话标题与任务状态均为虚构示例。*

## 快速安装

仓库已自带构建产物，克隆即可启用。在 macOS 桌面端运行以下命令安装用户登录项并配对本机 T3：

```sh
git clone https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

需要授权时 `enable` 会调用官方 `t3 pair` 配对（也可稍后在**设置 → 本机连接**完成）。若 T3 未开回环调试端口，确认重新打开前请先保存工作。移动仓库或更换 Node 路径后重跑 `enable` 即可。

浏览器端可在 `edge://extensions` 开启开发人员模式并加载 [dist/edge-mv3/](dist/edge-mv3/)，或在脚本管理器导入 [dist/irisrail.user.js](dist/irisrail.user.js)，自托管地址在扩展选项页或 `@match` 补充。启用后，点用量明细齿轮或进入 **T3 Settings → Appearance** 可切换三套预设与 **Auto / 中文 / EN** 语言。

## 核心场景

### 查看上下文和额度

模型选择器旁常驻当前账号额度与上下文圆环，流式回复时同步显示输出速度与缓存命中率，窄屏自动折叠次要项。点击仪表栏可查看上下文构成与 65% / 80% 压缩标记、近期吞吐趋势和子任务用量汇总，临近上限时一键填入 `/compact`。桌面端下，Codex 跟随当前 ChatGPT 实例，多账号 Antigravity 按模型切换 Gemini 与 Claude/GPT 双池，代理网关单独标注。

### 跟进子任务

点父会话下方的子任务或关联聊天数量展开清单，再点条目即可在 T3 右栏打开。`⌘/Ctrl` 点击或中键点击可全宽打开，跨环境子任务会直达目标环境。每个子任务标出执行它的 provider，待审批、待答复或鉴权、未读结果依次排在前面。输入框上方的子任务预览默认关闭，可在 **设置 → 输入框** 开启。

### 分支与侧聊

**创建聊天分支**可从最近完成检查点在主区另开独立会话，原任务继续运行，后续可通过**查看来源会话**跳回分支起点。在主会话划词后点击**在侧边聊天中提问**，可直接把引文送入已有或新建侧聊，侧栏里的侧聊条目另带需要确认的删除按钮。

### 管理与导出会话

拖动左侧状态色条可在组内排序，会话行在松手前就移到落点。也可以按 `Alt + ↑ / ↓` 移动会话，或按 `Esc` 取消拖动。在设置中可选最多 3 个行尾快捷图标，并定制 `⋯` 菜单。两组都支持拖动或按 `Alt + ← / →` 调序。选为快捷图标的操作在 `⋯` 设置中原位置灰，侧栏太窄时仍可从 `⋯` 找到溢出的图标。**删除会话**可单独加入 `⋯`，沿用 T3 的删除确认偏好。右键仍可打开完整的原生菜单。

已配对的会话归档后有 8 秒可以撤销。自动任务可单独静音成功提醒，审批和答复请求仍会提示。选择 **导出 Markdown** 后可指定保存位置，或使用浏览器下载。导出优先读取完整历史，若只能读取当前会话的可见消息，对话框会注明范围。

<details>
<summary>更多界面与概念图（虚构示例）</summary>

<p><img src="docs/images/settings-demo.png" alt="IrisRail 设置面板、语言切换与宿主隐私界面（虚构示例）" width="520" /></p>
<p><img src="docs/images/composer-guide.webp" alt="IrisRail 输入框仪表栏概念示意图（虚构示例）" width="720" /></p>
<p><img src="docs/images/sidebar-guide.webp" alt="IrisRail 父会话、委派子任务与侧聊关系概念示意图（虚构示例）" width="720" /></p>

*设置界面在隔离浏览器中渲染，手绘图示意输入框指标与父子会话结构，均为虚构示例。*

</details>

## 隐私与范围

IrisRail 不引入第三方 npm 依赖，也不收集遥测。本机控制仅监听 `127.0.0.1`，配对凭据存于 macOS 钥匙串，磁盘配额缓存脱敏保存。浏览器端同样可用侧栏、仪表栏与导出功能，而本机多账号额度探测、宿主隐私控制（拦截 T3 遥测、关闭后台 CLI 检查、检视外部配对）以及自动备份后的数据库清理压缩需要 macOS 守护。

<details>
<summary>维护、卸载与开发参考</summary>

在原目录运行 `git pull --ff-only origin main` 升级。macOS 执行 `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"` 并用 `node bin/irisrail.mjs status` 确认守护就绪，浏览器端重新加载扩展或重导脚本并刷新页面。

卸载时在 macOS 运行 `node bin/irisrail.mjs disable` 并在 **T3 Settings → Access** 撤销配对，浏览器端移除扩展或脚本并刷新页面。

可选的自定义 HTTP 配额源可在桌面端**套餐配额**中设置（也可把守护的 `http://127.0.0.1:47331/quota.json` 接入 T3），格式与服务见 [src/quota/schema.mjs](src/quota/schema.mjs) 和 [src/quota/server.mjs](src/quota/server.mjs)。

完整命令请运行 `node bin/irisrail.mjs --help` 或查看 [bin/irisrail.mjs](bin/irisrail.mjs)，本地构建与测试使用 `npm run build` 和 `npm run check`。

</details>
