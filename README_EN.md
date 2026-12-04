<h1 align="center"><img src="docs/images/overview/irisrail.png" width="48" height="48" align="absmiddle" alt=""> IrisRail</h1>

<p align="center">An unofficial add-on for T3 Code. Follow subtasks from their parent thread and see quota, cache hits and output speed beside the model picker.</p>

<p align="center"><a href="#macos-desktop">Install on macOS</a> · <a href="#edge-extension">Edge extension</a> · <a href="#userscript">Userscript</a><br><sub><a href="docs/guide/en.md">Illustrated guide</a> · <a href="README.md" lang="zh-CN">简体中文</a></sub></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/overview/en-dark-sidebar.webp">
  <source media="(max-width: 600px)" srcset="docs/images/overview/en-light-sidebar.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview/en-dark.webp">
  <img src="docs/images/overview/en-light.webp" alt="The Tide Atlas parent thread shows the map legend waiting for approval, the shore trail in progress and the tide table completed.">
</picture>

[Stable release v1.1.1](https://github.com/dechaosong/IrisRail/releases/tag/v1.1.1) · Tested with stable T3 Code <!-- t3-stable -->`0.1.13`<!-- /t3-stable --> · [MIT license](LICENSE)

## Working in T3

- **Find the task waiting for you.** The parent row counts pending approvals, running tasks and unread failures. Expand **Subtasks** and click the one that needs approval to handle it in T3’s native right pane. [Compare the native and enhanced sidebar](docs/guide/en.md#subtasks)
- **Follow a question without losing your place.** Select a passage in the main conversation to start a side chat. **Add to chat** puts a reference in the parent’s next draft. To try a different approach, create a branch from the thread row. [Side chats and branches](docs/guide/en.md#side-chats-and-branches)
- **See where the tokens went.** Click the numbers by the model to inspect context usage, cache hits, output speed over time and tokens used by related subtasks. On a paired Mac, compare remaining quota and reset times across Codex accounts and Antigravity model pools. [Reading usage](docs/guide/en.md#usage-and-speed) · [Comparing accounts](docs/guide/en.md#account-quotas)

## Installation

All three installs share the sidebar and composer. Choose the macOS integration for cross-account quotas, in-window updates and local maintenance. Browser installs use the readings supplied by the open T3 site.

### macOS desktop

You’ll need Git, **Node.js 22.13 or later**, and the T3 app at `/Applications/T3 Code (Beta).app`. Run these commands from a directory where you plan to keep the checkout. [Download T3 Code](https://github.com/pingdotgg/t3code/releases)

```sh
git clone --depth 1 --branch v1.1.1 https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
```

Open a T3 thread and click the usage reading next to its model. After restarting your Mac, open T3 as usual. If the window needs to reopen, IrisRail prompts at most once per T3 launch. Choose **Later** to keep working. When ready, press `⌘ Space` and search for **IrisRail**. [Connection checks and recovery](docs/guide/en.md#updates-recovery-and-removal)

### Edge extension

Download and unzip the [Edge extension](https://github.com/dechaosong/IrisRail/releases/download/v1.1.1/irisrail-edge-v1.1.1.zip). Open `edge://extensions`, enable **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`. Refresh T3.

### Userscript

Import [irisrail.user.js](https://github.com/dechaosong/IrisRail/releases/download/v1.1.1/irisrail.user.js) into Tampermonkey or Violentmonkey, then refresh T3. Both browser installs cover `https://app.t3.codes` and local HTTP pages on `localhost` and `127.0.0.1` by default. [Self-hosted sites](docs/guide/en.md#browser-and-self-hosted-sites)

## Settings and privacy

Open **T3 Settings → Appearance → IrisRail**, or click the gear in Usage details. New installs use the **Full** preset. Choose **Focus** or **Power saver**, or adjust row shortcuts, state colors and side-pane usage individually. [Presets, thread actions and Markdown export](docs/guide/en.md#settings-and-thread-actions)

T3 and your provider handle model calls and sign-in. IrisRail collects no telemetry. The browser uses the current site’s session. The macOS service connects to T3 over loopback and stores its pairing credential in Keychain. Desktop integration opens a local debugging port that other processes running as the same macOS user may also access. [Data flows, permissions and cleanup](docs/guide/en.md#data-and-permissions)

## Development and compatibility

All three installs share a [UI runtime](src/runtime/) and [T3 adapters](src/adapters/). The [macOS service](src/desktop/) attaches the window, pairs with T3 and reads local account quotas. Run `npm run check` from the checkout to build the distributions and run the tests. Browser tests use Microsoft Edge.

IrisRail tracks stable T3 releases and orchestration protocol `v2`. Daily checks verify the official macOS arm64 archive checksum and exercise thread history, the right pane, usage and Markdown export against an isolated T3 host. [Verified releases](docs/t3-compatibility.json) · [Compatibility runs](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml) · [Report an issue](https://github.com/dechaosong/IrisRail/issues)
