<h1 align="center"><img src="docs/images/overview/irisrail.png" width="48" height="48" align="absmiddle" alt=""> IrisRail</h1>

<p align="center">An unofficial add-on for T3 Code. Follow subtasks from their parent thread and see quota, cache hits and output speed beside the model picker.</p>

<p align="center"><a href="#macos-desktop">Install on macOS</a> · <a href="#edge-extension">Edge extension</a> · <a href="#userscript">Userscript</a><br><sub><a href="docs/guide/en.md">Illustrated guide</a> · <a href="README.md" lang="zh-CN">简体中文</a></sub></p>

<picture>
  <source media="(max-width: 600px)" srcset="docs/images/overview/en-dark-sidebar.webp">
  <img src="docs/images/overview/en-dark.webp" alt="The Tide Atlas parent thread shows the map legend waiting for approval, the shore trail in progress and the tide table completed.">
</picture>

[Stable release v1.2.7](https://github.com/dechaosong/IrisRail/releases/tag/v1.2.7) · Tested with stable T3 Code <!-- t3-stable -->`0.1.14`<!-- /t3-stable --> · [MIT license](LICENSE)

## Features

### Handle subtasks from the parent thread

The parent row shows pending approvals, running tasks and unread failures. Expand it and choose a task to approve a command, read its result or continue the conversation in T3’s native right pane. Both parent and subtask rows use a subtle status tint. Completed results stay bold until you read them.

### Take a question aside and bring the answer back

Select a passage to ask a follow-up in a side chat. **Add to chat** places a reference in the parent’s draft. When two approaches need room to develop, branch the thread and use the sidebar to return to its source.

<a href="docs/images/guide/en/related.png"><img src="docs/images/guide/en/related.png" width="410" alt="Tide Atlas lists a side chat and a rainy-day branch together. The side-chat menu offers Add to chat."></a>

### Collapse failed turns and load earlier turns

Under Composer, enable turn folding to collapse tool calls, progress messages and recovered retries in an individual failed or stopped turn. The final error stays visible. A separate option automatically loads earlier turns in long conversations. Both options are off by default. [Turn details settings](docs/guide/en.md#turn-details)

### See how fast a reply is streaming and where the tokens went

The model picker shows remaining quota, the input cache hit rate and output speed over the last five seconds. Open Usage details for context usage, a three-minute speed chart and the combined token usage of related subtasks. To inspect a single reply, enable per-reply usage in Settings and click the token count to the left of its timestamp. A side chat or subtask shows its own readings in the right pane. [How usage and speed are calculated](docs/guide/en.md#usage-and-speed)

<a href="docs/images/guide/en/composer.png"><img src="docs/images/guide/en/composer.png" width="660" alt="Weekly quota, input cache hit rate and output speed appear beside the model picker."></a>

### Compare account quotas in one place

On a paired Mac, open the account overview from any thread. Check when each Codex account’s five-hour and weekly limits reset, or compare the Gemini and Claude / GPT pools on Antigravity. Usage details shows the Codex reset-card count above available credits. Turn on **Show reset times** in the account overview to see each known expiry in local time. Refresh a single account when that’s all you need. [Quota sources and forecasts](docs/guide/en.md#account-quotas)

<a href="docs/images/guide/en/accounts.png"><img src="docs/images/guide/en/accounts.png" width="620" alt="The account view shows five-hour and weekly quota readings and reset times for each account and model pool."></a>

### Put frequent actions on the thread row

Pick up to three shortcuts, including archive, mark unread, branch and export to Markdown. Drag the handle on the left of a thread to reorder it. You can adjust the state tint and left stripe separately or undo a recent archive on desktop. In the project folder view, turn on **Highlight project headers** for warm gray rows and semibold project names. [Thread actions and presets](docs/guide/en.md#settings-and-thread-actions)

### Open HTML files and links in your default browser

On macOS, right-click an HTML file or web link in a message, or an HTML file tab or browser tab in the right pane, and choose **Open in external browser**. On a paired Mac, local HTML opens from its original location so relative stylesheets, scripts and images load. Opening a background tab this way keeps the current tab selected. The option is on by default. [Context menu and settings](docs/guide/en.md#open-html-files-and-links-in-your-default-browser)

## Installation

All three installs share the sidebar and composer. Choose the macOS integration for cross-account quotas, in-window updates and local maintenance. Browser installs use the readings supplied by the open T3 site.

### macOS desktop

You’ll need Git, **Node.js 22.13 or later**, and the T3 app at `/Applications/T3 Code (Beta).app`. Run these commands from a directory where you plan to keep the checkout. [Download T3 Code](https://github.com/pingdotgg/t3code/releases)

```sh
git clone --depth 1 --branch v1.2.7 https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
```

Open a T3 thread and click the usage reading next to its model. After restarting your Mac, open T3 as usual. If the window needs to reopen, IrisRail prompts at most once per T3 launch. Choose **Later** to keep working. When ready, press `⌘ Space` and search for **IrisRail**. [Connection checks and recovery](docs/guide/en.md#updates-recovery-and-removal)

### Edge extension

Download and unzip the [Edge extension](https://github.com/dechaosong/IrisRail/releases/download/v1.2.7/irisrail-edge-v1.2.7.zip). Open `edge://extensions`, enable **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`. Refresh T3.

### Userscript

Import [irisrail.user.js](https://github.com/dechaosong/IrisRail/releases/download/v1.2.7/irisrail.user.js) into Tampermonkey or Violentmonkey, then refresh T3. Both browser installs cover `https://app.t3.codes` and local HTTP pages on `localhost` and `127.0.0.1` by default. [Self-hosted sites](docs/guide/en.md#browser-and-self-hosted-sites)

## Settings and privacy

Open **T3 Settings → Appearance → IrisRail**, or click the gear in Usage details. New installs use the **Full** preset. Choose **Focus** or **Power saver**, or adjust row shortcuts, state colors and side-pane usage individually. [Presets, thread actions and Markdown export](docs/guide/en.md#settings-and-thread-actions)

T3 and your provider handle model calls and sign-in. IrisRail collects no telemetry. The browser uses the current site’s session. The macOS service connects to T3 over loopback and stores its pairing credential in Keychain. Desktop integration opens a local debugging port that other processes running as the same macOS user may also access. [Data flows, permissions and cleanup](docs/guide/en.md#data-and-permissions)

## Development and compatibility

All three installs share a [UI runtime](src/runtime/) and [T3 adapters](src/adapters/). The [macOS service](src/desktop/) attaches the window, pairs with T3 and reads local account quotas. Run `npm run check` from the checkout to build the distributions and run the tests. Browser tests use Microsoft Edge.

IrisRail tracks stable T3 releases and orchestration protocol `v2`. When the daily check finds a new release, it verifies the official macOS arm64 archive checksum and exercises thread history, native menus, the right pane, draft model selection, unread markers, usage and Markdown export in an isolated T3 host. It also right-clicks a background HTML tab and checks the file contents served by the URL that T3 returns. [Verified releases](docs/t3-compatibility.json) · [Compatibility runs](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml) · [Report an issue](https://github.com/dechaosong/IrisRail/issues)
