<h1 align="center"><img src="docs/images/overview/irisrail.png" width="48" height="48" align="absmiddle" alt=""> IrisRail</h1>

<p align="center">An unofficial add-on for T3 Code. Track subtasks in the sidebar, inspect context growth turn by turn and compare token usage across sessions.</p>

<p align="center"><a href="#macos-desktop">Install on macOS</a> · <a href="#edge-extension">Edge extension</a> · <a href="#userscript">Userscript</a><br><sub><a href="docs/guide/en.md">Illustrated guide</a> · <a href="README.md" lang="zh-CN">简体中文</a></sub></p>

[IrisRail v2.0.0](https://github.com/dechaosong/IrisRail/releases/tag/v2.0.0) · Tested with stable T3 Code <!-- t3-stable -->`0.1.15`<!-- /t3-stable --> · [MIT license](LICENSE)

## Features

### See where the tokens went

Click the reading beside the model picker, then **View session analysis**. Select a point on the context chart to see how much the window grew and inspect that turn’s input and tool outputs. **All session usage** opens **Usage statistics** in Settings. Choose a day, project or model, then open a session to inspect the turn with the largest context increase in that range. [Session analysis](docs/guide/en.md#session-analysis) · [Usage statistics](docs/guide/en.md#usage-statistics)

<a href="docs/images/guide/en/usage-statistics.png"><img src="docs/images/guide/en/usage-statistics.png" width="560" alt="Usage statistics for the fictional Atlas project, with daily input and a breakdown by session."></a>

### Handle subtasks from the parent thread

The parent row shows pending approvals, running tasks and unread failures. Expand it and choose a task to approve a command, read its result or continue the conversation in T3’s native right pane. Both parent and subtask rows use a subtle status tint. Completed results stay bold until you read them.

### Take a question aside and bring the answer back

Select text in a reply and use T3 0.1.15’s native side-chat button. IrisRail also lets you quote reasoning or tool output into a right-pane draft. **Add to chat** places a reference in the parent’s draft. When two approaches need room to develop, branch the thread and use the sidebar to return to its source.

### Collapse failed turns and load earlier turns

Under Composer, enable turn folding to collapse tool calls, progress messages and recovered retries in an individual failed or stopped turn. The final error stays visible. A separate option automatically loads earlier turns in long conversations. Both options are off by default. [Turn details settings](docs/guide/en.md#turn-details)

### Check output speed while a reply streams

The model picker shows remaining quota, the input cache hit rate and output speed over the last five seconds. Open Usage details for context usage, a three-minute speed chart and the combined token usage of related subtasks. To inspect a single reply, enable per-reply usage in Settings and click the token count to the left of its timestamp. A side chat or subtask shows its own readings in the right pane. [How usage and speed are calculated](docs/guide/en.md#usage-and-speed)

### Compare account quotas in one place

On a paired Mac, open the account overview from any thread. Check when each Codex account’s five-hour and weekly limits reset, or compare the Gemini and Claude / GPT pools on Antigravity. Codex reset cards and available credits have separate readings. A credit balance appears when the account source reports it. For Antigravity, you can enable post-reset activation separately for each pool’s 7-day and 5-hour windows. Both switches default to off. Each activation task stays in the T3 sidebar until you archive or delete it. [Quota sources and forecasts](docs/guide/en.md#account-quotas)

### Adjust sidebar colors and row shortcuts

Adjust the status tint and stripe brightness independently for conversations and subtasks. You can also choose a project header color. Pick up to three row shortcuts, such as archive or export to Markdown. The `⋯` and right-click menus use T3 0.1.15’s native menu for the selected row. [Sidebar appearance and thread actions](docs/guide/en.md#settings-and-thread-actions)

### Open HTML files and links in your default browser

On macOS, T3 offers **Open in system browser** for web links in messages. IrisRail adds the same action to HTML files in messages and to web and HTML file tabs in the right pane. On a paired Mac, local HTML opens from its original location so relative stylesheets, scripts and images load. Opening a background tab this way keeps the current tab selected. The option is on by default. [Context menu and settings](docs/guide/en.md#open-html-files-and-links-in-your-default-browser)

## Installation

All three installs share the sidebar and composer. Choose the macOS integration for cross-account quotas, in-window updates and local maintenance. Browser installs use the readings supplied by the open T3 site.

### macOS desktop

You’ll need Git, **Node.js 22.13 or later**, and the T3 app at `/Applications/T3 Code (Beta).app`. Run these commands from a directory where you plan to keep the checkout. [Download T3 Code](https://github.com/pingdotgg/t3code/releases)

```sh
git clone --depth 1 --branch v2.0.0 https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
```

Open a T3 thread and click the usage reading next to its model. After restarting your Mac, open T3 as usual. If the window needs to reopen, IrisRail prompts at most once per T3 launch. Choose **Later** to keep working. When ready, press `⌘ Space` and search for **IrisRail**. [Connection checks and recovery](docs/guide/en.md#updates-recovery-and-removal)

### Edge extension

Download and unzip the [Edge extension](https://github.com/dechaosong/IrisRail/releases/download/v2.0.0/irisrail-edge-v2.0.0.zip). Open `edge://extensions`, enable **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`. Refresh T3.

### Userscript

Import [irisrail.user.js](https://github.com/dechaosong/IrisRail/releases/download/v2.0.0/irisrail.user.js) into Tampermonkey or Violentmonkey, then refresh T3. Both browser installs cover `https://app.t3.codes` and local HTTP pages on `localhost` and `127.0.0.1` by default. [Self-hosted sites](docs/guide/en.md#browser-and-self-hosted-sites)

## Settings and privacy

Open **T3 Settings → Appearance → IrisRail**, or click the gear in Usage details. New installs use the **Full** preset. Choose **Focus** or **Power saver**, or adjust row shortcuts, state colors and side-pane usage individually. [Presets, thread actions and Markdown export](docs/guide/en.md#settings-and-thread-actions)

T3 and your provider handle model calls and sign-in. IrisRail collects no telemetry. The browser uses the current site’s session. The macOS service connects to T3 over loopback and stores its pairing credential in Keychain. Desktop integration opens a local debugging port that other processes running as the same macOS user may also access. [Data flows, permissions and cleanup](docs/guide/en.md#data-and-permissions)

## Development and compatibility

All three installs share a [UI runtime](src/runtime/) and [T3 adapters](src/adapters/). The [macOS service](src/desktop/) attaches the window, pairs with T3 and reads local account quotas. Run `npm run check` from the checkout to build the distributions and run the tests. Browser tests use Microsoft Edge.

IrisRail tracks stable T3 releases and orchestration protocol `v2`. When the daily check finds a new release, it verifies the official macOS arm64 archive checksum and exercises thread history, native menus, the right pane, draft model selection, unread markers, usage and Markdown export in an isolated T3 host. It also right-clicks a background HTML tab and checks the file contents served by the URL that T3 returns. [Verified releases](docs/t3-compatibility.json) · [Compatibility runs](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml) · [Report an issue](https://github.com/dechaosong/IrisRail/issues)
