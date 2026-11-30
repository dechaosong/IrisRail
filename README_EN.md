# IrisRail

[简体中文](README.md) | **English**

![Version 0.8.0](https://img.shields.io/badge/version-0.8.0-315fce)
[![MIT License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
![Node 22.13+](https://img.shields.io/badge/Node-%3E%3D22.13-43853d)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Web-606775)
![T3 baseline Beta 0.1.13](https://img.shields.io/badge/T3%20baseline-Beta%200.1.13-6243ad)

> **Unofficial community enhancement for T3 Code.**
> Built against T3 Code Beta 0.1.13 and orchestration protocol 2.

IrisRail adds a compact usage dashboard beside the model picker and puts common session actions directly in the T3 sidebar. Desktop, Edge MV3, and the userscript share one UI runtime, follow T3's light and dark themes, and support live switching between Simplified Chinese and English (**Auto / 中文 / EN**).

## Features and platforms

| Feature | macOS desktop daemon | Edge MV3 | Userscript |
| --- | --- | --- | --- |
| Session states, duration, actions, and drawers | ✓ | ✓ | ✓ |
| Context usage, cache hit rate, and streaming TPS | ✓ | ✓ | ✓ |
| Native right pane for related sessions | ✓ | ✓ | ✓ when the host navigation is available |
| Same-origin T3 quota sources | ✓ | ✓ | ✓ |
| Local Codex and Antigravity account probes and disk cache | ✓ | | |
| Create a chat branch from the sidebar | With pairing | With same-origin thread access | With same-origin thread access |
| Ask in side chat from selected text | With pairing | With same-origin thread access | With same-origin thread access |
| Markdown export and language switching | ✓ | ✓ | ✓ |
| Telemetry blocking, CLI checks, connection audit, and database maintenance | ✓ | | |
| Background notifications | ✓ | Browser permission | Browser permission |

Edge MV3 and the userscript run on platforms with the corresponding browser or userscript manager. Desktop daemon installation currently supports macOS.

### Composer dashboard

The footer shows quota, cache hit rate, output speed, and context occupancy. A new draft starts at **◔ 0%**. As room shrinks, output speed, cache, and the secondary quota window fold away to leave room for native controls.

- **Quota and last known readings.** Codex follows the selected ChatGPT subscription. If you have multiple Antigravity accounts, the footer shows quota for the selected T3 instance and picks the Gemini or Claude/GPT pool for the current model. Open the details panel to see both pools for that account. Choose **5h + Weekly**, **Weekly Only**, or **Auto Alert** under **HUD Quota Period**. Weekly Only falls back to 5h when needed. Auto Alert shows the period with less quota remaining. The HUD keeps the latest sanitized reading through a failed refresh or reconnect and marks expired readings with an amber dot. Details show the age and a retry action.
- **Output speed and recent turns.** IrisRail uses provider streaming token counters when available and estimates from visible chat text otherwise. Estimated TPS carries **≈**. Official output counts and elapsed time provide the final turn average. Details plot up to 12 completed main-agent turns plus the current streaming point when available. Hover to inspect a turn's rate and output tokens.
- **Context and cache.** The 440 px panel fits context composition, four token totals, conversation overview, a throughput chart, and side-by-side 5h and weekly quota cards in a typical desktop viewport. The context bar is static. Its segments resize immediately when usage changes. Hover over a segment or legend item to highlight both. The exact token count and share appear in a reserved line below the legend. A dashed gray line marks the 65% compaction guide and a solid rose line marks the auto-compaction threshold, which defaults to 80%. When usage reaches the lower of the two marks, select **Insert /compact** to put the command in an empty composer for you to send. Active main conversations refresh detail at intervals of at least 1.5 seconds.
- **Conversation overview.** Current model, cache hit rate, and related subtask usage appear on separate rows, with values aligned on the right alongside throughput. Opening details fetches related execution threads, up to four at a time, to report combined tokens and the input-weighted cache hit rate. A tooltip shows how many subtasks have usage data.

### Sidebar and side chats

- Under **Sidebar → More conversation actions (⋯)**, choose whether to show drag to reorder, archive, mark unread, and export Markdown. Hover or focus a conversation with available actions to reveal **⋯**, then hover over the button or activate it with the keyboard to expand the actions. Turning off the parent switch hides both the row buttons and the entries IrisRail adds to T3’s context menu.
- Full mode enables the parent switch and reordering by default. Focus and power-saving modes turn both off by default. Drag above the first row or below the last row in sortable sections. Dragging near the sidebar edge scrolls the list. **Alt+↑/↓** also reorders from the drag handle.
- Right-click a conversation in the sidebar and choose **Create chat branch** to open an independent conversation in the main pane. It inherits the latest completed turn with a checkpoint from the row you clicked. The source conversation can keep running. If its first turn is still running, wait for its first checkpoint. If you have the `$branch-return` skill installed, invoke it in the branch to send new findings back to the source conversation.
- The branch pill counts related conversations and opens the full drawer. The newest active subtask previews by default and closes when the active work finishes. You can switch to manual expansion. Click an item to open T3’s native right pane. **⌘/Ctrl+click** or middle click opens it full width.
- Select 2–1600 characters in a main conversation. **Ask in side chat** appears once when you release the pointer or finish the keyboard selection. It appears beside **Cite** where T3 offers that action. Click it to append the quote to the open side chat or create one and focus its composer.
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

On macOS, **enable** installs the per-user LaunchAgent, starts the daemon, and pairs through the official `t3 pair` flow if needed. The **Local connection** settings tab can start the same pairing. If T3 was started without a local debug port, save your work before accepting the prompt to reopen it. If you move the checkout or Node executable, run **enable** again to update the installed paths.

- **Edge** — Open `edge://extensions`, turn on Developer mode, and load the unpacked `dist/edge-mv3/` directory. Grant a self-hosted T3 origin from extension options.
- **Userscript** — Import `dist/irisrail.user.js` into a userscript manager. Adjust its `@match` for a self-hosted T3 origin if needed.
- **Uninstall** — Run `node bin/irisrail.mjs disable` on macOS. Revoke the IrisRail pairing in **T3 Settings → Access**. Remove the extension or userscript in its manager, then reload T3.

### Upgrade an existing installation

On the `main` branch of your original checkout, run `git pull --ff-only origin main`. The repository includes the built files. Reload the installation you use.

- **macOS desktop daemon.** Run `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"` to restart the installed daemon. Once it starts, run `node bin/irisrail.mjs status` and check that `version` is `0.8.0` and `daemon` is `ready`.
- **Edge extension.** Open `edge://extensions`, click **Reload** on IrisRail, then refresh the T3 page.
- **Userscript.** Reimport `dist/irisrail.user.js` in your userscript manager to update the existing script, then refresh the T3 page.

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

Open the gear in the usage panel or the IrisRail section in **T3 Settings → Appearance**. Choose full, focus, or power-saving mode to initialize the controls, then adjust individual options. Preferences are saved in `irisrail.settings.v1`. Choose **Auto / 中文 / EN** in the settings header to update IrisRail immediately. Auto follows the T3 page language.

| Section | Controls |
| --- | --- |
| Composer footer | Dashboard, quota, context, TPS, and cache. |
| Sidebar | State colors, More conversation actions and its four switches, subtask expansion, background notifications, and local device label. |
| Idle session time | Last total runtime, native relative time, or hidden. Full mode defaults to last total runtime. Focus and power-saving modes default to native relative time. T3 still shows active timers and unread badges. Drawer entries keep their own duration. |
| Quota | Remaining or used percentage, HUD Quota Period, individual account refresh, and an optional HTTP source. |
| Local connection | Daemon, window, pairing, and HTTP source status. |
| Privacy & Host | Telemetry blocking, automatic CLI update checks, connection audit, and deleted data cleanup and compaction. |

### Privacy, maintenance, and export

- **Telemetry and CLI updates.** Host changes are opt-in. **Block T3 telemetry** intercepts requests to `ingest.t3.codes` and its subdomains from attached desktop windows and opts out on future launches. **Disable background CLI update checks** updates `enableProviderUpdateChecks` in T3’s `settings.json`.
- **Connection audit and database maintenance.** The daemon checks listen addresses, relay settings, and active external pairings. **Clean & compact** backs up the database in `~/Library/Application Support/IrisRail/backups/` and retains the two most recent backups. It clears projection details and succeeded or cancelled effects for deleted conversations with no active runs, preserving tombstones and event watermarks. The interface shows progress, the pending conversation count, and the result. If the database is busy, the purge stays committed and you can run compaction again when it is idle.
- **Markdown export.** Export is off by default in every preset. Upgrading also turns off the old default. Enable **Sidebar → More conversation actions (⋯) → Export Markdown** to download from a conversation’s **⋯** button or context menu. IrisRail reads the selected conversation’s full history, preserving roles, timestamps, and code blocks. If history is unavailable for the conversation you currently have open, IrisRail can export its visible messages and tells you when it does so.

## Custom HTTP quota source

Enter a full HTTP(S) endpoint in **Subscription quota → Custom HTTP quota source (advanced)** in a paired desktop environment. Save the field empty to disable the source. IrisRail validates a **Quota Source v1** JSON response. T3 can also consume the daemon's `http://127.0.0.1:47331/quota.json` under **Settings → Providers → Usage providers**.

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
