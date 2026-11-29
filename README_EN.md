# IrisRail

[简体中文](README.md) | **English**

![Version 0.7.0](https://img.shields.io/badge/version-0.7.0-315fce)
[![MIT License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
![Node 22.13+](https://img.shields.io/badge/Node-%3E%3D22.13-43853d)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Web-606775)
![T3 baseline Beta 0.1.13](https://img.shields.io/badge/T3%20baseline-Beta%200.1.13-6243ad)

> **Unofficial community enhancement for T3 Code.**
> Built against T3 Code Beta 0.1.13 and orchestration protocol 2.

IrisRail adds a compact usage dashboard beside the model picker and puts common session actions directly in the T3 sidebar. Desktop, Edge MV3, and the userscript share one UI runtime and follow T3's light and dark themes. The current interface uses Simplified Chinese labels.

## Features and platforms

| Feature | macOS desktop daemon | Edge MV3 | Userscript |
| --- | --- | --- | --- |
| Session states, duration, actions, and drawers | ✓ | ✓ | ✓ |
| Context usage, cache hit rate, and streaming TPS | ✓ | ✓ | ✓ |
| Native right pane for related sessions | ✓ | ✓ | ✓ when the host navigation is available |
| Same-origin T3 quota sources | ✓ | ✓ | ✓ |
| Local Codex and Antigravity account probes and disk cache | ✓ | | |
| Create a Side Chat from selected text | ✓ with pairing | | |
| Background notifications | ✓ | Browser permission | Browser permission |

Edge MV3 and the userscript run on platforms with the corresponding browser or userscript manager. Desktop daemon installation currently supports macOS.

### Composer dashboard

The footer shows quota, cache hit rate, output speed, and context occupancy. A new draft starts at **◔ 0%**. As room shrinks, output speed, cache, and the secondary quota window fold away to leave room for native controls.

- **Quota and last known readings.** Codex follows the selected ChatGPT subscription. Antigravity supports the Gemini and Claude/GPT pools, selects the pool from the current model, and shows both in the details panel. The default footer shows the main window, usually weekly, with a choice to show 5h and weekly side by side. The desktop disk cache serves the previous reading in the first quota response with no upstream wait, then silently refreshes it. Previous readings carry the **上次读数** label.
- **Output speed and recent turns.** IrisRail uses provider streaming token counters when available and estimates from visible chat text otherwise. Estimated TPS carries **≈**. Official output counts and elapsed time provide the final turn average. Details plot up to 12 completed main-agent turns plus the current streaming point when available. Hover to inspect a turn's rate and output tokens.
- **Context and cache.** The panel shows token counts, context composition, compaction thresholds, and the cumulative input cache-hit rate. An active main conversation refreshes its detail on a lightweight interval of at least 1.5 seconds. When the threshold is reached, **填入 /compact** inserts the command into an empty composer for you to send.
- **Related execution usage.** Opening details displays the combined token total and input-weighted cache hit rate for up to 20 related execution threads with usage data.

### Sidebar and follow-ups

- Hover or focus a pinned card, folder row, or flat row to reveal the glass action capsule for drag, archive, and mark unread. Native trailing controls remain accessible. Use **Alt+↑/↓** on the drag handle in manually ordered sections.
- The **▸ N** pill opens a drawer of delegated tasks and Side Chats. Click a row to open T3's native right pane. Use **⌘/Ctrl+click** or middle click to open it full width. On paired desktop, select 2–1600 characters in a main conversation and click **💬 侧栏追问** to fork a Side Chat and put the quote in its empty composer.
- State colors distinguish running, approvals, input or plan confirmation, failure, and completed unread. Background notifications can alert you to actionable requests and completions, and avoid duplicating notifications already covered by T3.
- Archive follows T3's confirmation setting. In a paired environment, the top notification gives you eight seconds to undo, with the countdown paused while hovered or focused.

## Install, enable, and remove

Clone the repository. The distributable files are included. Node.js **22.13+** is required for the CLI and local development.

```sh
git clone https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

On macOS, **enable** installs the per-user LaunchAgent, starts the daemon, and pairs through the official `t3 pair` flow if needed. The **本机连接** settings tab can start the same pairing. If T3 was started without a local debug port, save your work before accepting the prompt to reopen it. If you move the checkout or Node executable, run **enable** again to update the installed paths.

- **Edge** — Open `edge://extensions`, turn on Developer mode, and load the unpacked `dist/edge-mv3/` directory. Grant a self-hosted T3 origin from extension options.
- **Userscript** — Import `dist/irisrail.user.js` into a userscript manager. Adjust its `@match` for a self-hosted T3 origin if needed.
- **Uninstall** — Run `node bin/irisrail.mjs disable` on macOS. Revoke the IrisRail pairing in **T3 Settings → Access**. Remove the extension or userscript in its manager, then reload T3.

### CLI reference

Run `node bin/irisrail.mjs` from the checkout or use the installed `irisrail` executable.

| Command | Behavior |
| --- | --- |
| `irisrail enable` | Installs the current user's macOS LaunchAgent and pairs with the local T3 environment. |
| `irisrail disable` | Stops and removes the LaunchAgent. |
| `irisrail status` | Reports daemon, T3 window, connection, and quota-source state. |
| `irisrail daemon [--port PORT]` | Runs the daemon in the foreground, with port 47331 by default. |
| `irisrail daemon render-plist [--output FILE]` | Prints the macOS LaunchAgent plist or writes it to a new file. |
| `irisrail launch` | Starts T3 with loopback debugging after T3 has exited. |
| `irisrail attach` | Loads the runtime into an existing verified debug window for the current document. |
| `irisrail quota-server [--port PORT] [--config FILE] [--management-key KEY]` | Runs the standalone HTTP quota service, with port 47331 by default. |
| `irisrail --version` | Prints the version. |
| `irisrail --help`, `irisrail -h` | Shows help. |

## Settings

Open the gear in the usage panel or the IrisRail section in **T3 Settings → Appearance**. Choose full, focus, or power-saving mode to initialize the controls, then adjust individual options. Preferences are saved in `irisrail.settings.v1`.

| Section | Controls |
| --- | --- |
| Composer footer | Dashboard, quota, context, TPS, and cache. |
| Sidebar | State colors, hover actions, manual order, related tasks and Side Chats, background notifications, and local device label. |
| Idle session time | Last total runtime, native relative time, or hidden. Full mode defaults to last total runtime. Focus and power-saving modes default to native relative time. T3 still shows active timers and unread badges. Drawer entries keep their own duration. |
| Quota | Remaining or used percentage, one or two footer windows, individual account refresh, and an optional HTTP source. |
| Local connection | Daemon, window, pairing, and HTTP source status. |

## Custom HTTP quota source

Enter a full HTTP(S) endpoint in **套餐配额 → 自定义 HTTP 配额源（高级）** in a paired desktop environment. Save the field empty to disable the source. IrisRail validates a **Quota Source v1** JSON response. T3 can also consume the daemon's `http://127.0.0.1:47331/quota.json` under **Settings → Providers → Usage providers**.

```json
{
  "version": 1,
  "accounts": [{
    "id": "work",
    "label": "Work account",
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

Window kinds are `session`, `weekly`, `monthly`, and `other`. Use a percentage from 0 through 100. The optional `resetsAt` is a UTC ISO-8601 timestamp. Match `providerInstanceId` to the T3 instance when supplying per-account data. Responses are limited to 1 MiB.

The standalone service accepts a quota JSON file or a config that specifies one `stateFile` or a local `provider` module exporting `collect`. Set `IRISRAIL_MANAGEMENT_KEY` to require a bearer token for the compatible GET endpoints `/quota.json` and `/healthz`.

## Performance, privacy, and security

- Zero third-party npm dependencies and zero IrisRail telemetry. Revision long polling and visibility-aware timers target 0% steady-state idle CPU. Power-saving mode defers background refresh.
- The desktop control service and debugging channel use loopback `127.0.0.1`. Outbound traffic can come from T3 itself, provider CLI probes, or an optional HTTP source you configure. Web clients read their T3 origin.
- The daemon stores the paired T3 authorization in the macOS Keychain and uses a private Unix socket for local CLI control. The desktop HTTP API validates the Origin and short-lived credentials granted to verified main documents. Rotated credentials overlap for 15 seconds at most. Closing or navigating away revokes them.
- `quota-cache.json` in the IrisRail application support directory has mode `0600`. It keeps up to seven days of quota windows, plan labels, credits, and check times. Provider instance identifiers are hashed for cache lookup and authorization stays in the Keychain.

## Develop and test

```sh
npm run build
npm run check
git diff --check
```

The build writes `dist/ui-runtime.js`, `dist/edge-mv3/`, and `dist/irisrail.user.js`. Tests use synthetic T3 services and pages, temporary state directories, and a separate headless Microsoft Edge profile. Set `IRISRAIL_TEST_EDGE` to the Edge executable path if automatic detection cannot find it.

IrisRail is released under the [MIT License](LICENSE).
