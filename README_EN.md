# IrisRail

[简体中文](README.md) | **English**

![Version 0.8.0](https://img.shields.io/badge/version-0.8.0-315fce)
[![MIT License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
![Node 22.13+](https://img.shields.io/badge/Node-%3E%3D22.13-43853d)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Web-606775)
![T3 baseline Beta 0.1.13](https://img.shields.io/badge/T3%20baseline-Beta%200.1.13-6243ad)

> **Unofficial community enhancement for T3 Code.**
> Built against T3 Code Beta 0.1.13 and orchestration protocol 2.

IrisRail adds a compact session and account usage HUD beside the model picker and brings status indicators, row shortcuts, subtasks, and related chats into the T3 sidebar. The macOS desktop daemon, Edge MV3 extension, and userscript share one UI runtime, follow T3's light and dark themes, and support live switching between **Auto / 中文 / English** from a globe-icon dropdown.

## Quick start

Clone the repository to get the prebuilt distributable files. **Node.js 22.13+** is required for the CLI and local development.

### macOS desktop daemon (full feature set)

```sh
git clone https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

`enable` installs the per-user LaunchAgent, starts the background daemon, and pairs through the official `t3 pair` flow when authorization is needed (you can also trigger pairing later from **Settings → Local connection**). If T3 is currently running without a local loopback debug port, save your work before accepting the prompt to reopen it. If you move the checkout or Node executable later, run `node bin/irisrail.mjs enable` again to update the LaunchAgent paths.

### Browser (Edge MV3 / Userscript)

- **Edge extension (MV3)**: Open `edge://extensions`, turn on **Developer mode**, and load the unpacked `dist/edge-mv3/` directory. Grant access to a self-hosted T3 origin from extension options.
- **Userscript**: Import `dist/irisrail.user.js` into your userscript manager. Adjust its `@match` rules if you run a self-hosted T3 origin.

Once active, click the HUD beside the model picker to open usage details and click its gear icon (or open the IrisRail card in **T3 Settings → Appearance**) to choose a preset and tune individual switches.

## Features and platforms

| Feature | macOS desktop daemon | Edge MV3 | Userscript |
| --- | --- | --- | --- |
| Session states, duration, shortcuts, and related lists | ✓ | ✓ | ✓ |
| Context usage, cache hit rate, and streaming TPS | ✓ | ✓ | ✓ |
| Open subtasks or related chats directly in T3's native right pane | ✓ | ✓ | ✓ when host navigation is available |
| Same-origin T3 quota sources | ✓ | ✓ | ✓ |
| Local Codex and Antigravity account probes and disk cache | ✓ | | |
| Create a chat branch from the sidebar | With pairing | With same-origin thread access | With same-origin thread access |
| Ask in side chat from selected text | With pairing | With same-origin thread access | With same-origin thread access |
| Markdown export and live language switching | ✓ | ✓ | ✓ |
| Telemetry blocking, CLI update checks, connections & pairing audit, and DB maintenance | ✓ | | |
| Background notifications | ✓ | Browser permission | Browser permission |

Edge MV3 and the userscript work on platforms with the corresponding browser or userscript manager. Desktop daemon installation currently supports macOS.

## Core features

### Composer HUD and usage details

![Hand-drawn diagram of the IrisRail composer HUD](docs/images/composer-guide.webp)

*Hand-drawn diagram of the composer HUD showing quota, context occupancy, and output speed (fictional example).*

The HUD sits beside the model picker and shows subscription quota, cache hit rate, output speed, and context occupancy; a new draft starts at **◔ 0%**. As horizontal room narrows, output speed, cache, and the secondary quota window fold away in order to preserve native T3 controls.

- **Multi-account dual-pool quota and freshness**: Codex follows the active ChatGPT subscription instance. With multiple Antigravity accounts, IrisRail reads file credentials per T3 instance, picks the Gemini or Claude/GPT pool for the current model, lets you switch between both pools in usage details, and rechecks the selected account when switching Antigravity accounts in the same conversation even if the model stays unchanged. Under **HUD Quota Period**, pick **5h + Weekly**, **Weekly Only** (falls back to 5h when no weekly window exists), or **Auto Alert** (shows whichever period has less remaining). Available credits show reading age underneath (e.g., “Updated 2m ago”), while the Antigravity pool switcher shows “2m ago” on its right. While loading, details show only that account's verified **Last reading**, whereas unverified cache from before an upgrade shows **Quota not yet verified**; expired windows refresh automatically on the next view, or manually at any time. If the daemon or refresh is temporarily unavailable, the HUD keeps the latest sanitized reading, flags stale quota with an amber dot, and offers **Retry** in details. Custom proxy gateways are labeled **Custom gateway** and excluded from official subscription quota.
- **Streaming TPS and recent throughput**: Uses official provider streaming token counters when available and estimates from visible chat text otherwise, marking estimates with **≈**. Completed turns compute their final average from official output tokens and elapsed time. Usage details plot up to 12 completed main-agent turns plus the live streaming point when available; hover any point to inspect its throughput and output tokens.
- **Context breakdown and compaction cues**: The 440 px details panel combines context composition, cumulative tokens, throughput, and quota. The context bar stays static; hovering a segment or focusing a legend item highlights both and displays that segment's share of the full context window in place. A dashed gray line marks the 65% compaction guide and a solid rose line marks the auto-compaction threshold (80% by default). Once usage reaches the lower mark, **Insert /compact** fills an empty composer for you to send.
- **Conversation overview and subtask rollup**: Current model, cache hit rate, and related subtask usage appear on separate rows with right-aligned values. Opening details queries up to four related execution subtasks concurrently to aggregate total tokens and input-weighted cache hit rate, displaying **Syncing…** while loading and a hover tooltip with the number of reporting subtasks.

### Sidebar, subtasks, and related chats

![Hand-drawn diagram of a parent conversation with a delegated subtask and side chat](docs/images/sidebar-guide.webp)

*Hand-drawn diagram of a parent conversation with its delegated subtask and side chat (fictional example).*

<p><img src="docs/images/sidebar-demo.png" alt="IrisRail sidebar and related lists rendered in an isolated browser with a fictional host UI and demo data" width="420" /></p>

*IrisRail sidebar and related lists rendered in an isolated browser; the host UI, conversation titles, and task states are fictional demo data.*

- **Related lists and native right-pane opening**: Parent conversations with subtasks or related chats keep their counts visible. Clicking a parent's count expands only the **Subtasks** or **Related chats** list, with no secondary inline detail view; clicking an item opens it directly in **T3's native right pane**—covering same-environment **subtasks**, **side chats**, and ordinary **chat branches** opened from the list. **Cross-environment subtasks** open the full conversation directly in the target environment. When the host lacks right-pane support, IrisRail falls back to opening in the main pane; **Cmd/Ctrl+click** or **middle-click** opens full-width in the main pane. Expanded list state per parent row is preserved when you switch conversations.
- **Executing instance badges and side-chat deletion**: Each subtask shows the brand icon and name initials of its actual executing instance, while unknown brands display a generic icon with the instance abbreviation; opened subtasks follow their actual run data. The **trash button is exclusive to side chats** (not shown on subtasks or regular branches) and reuses T3's native deletion with confirmation always required—when the host's delete confirmation is turned off, IrisRail prompts once before deleting.
- **Priority order, branch origin, and composer preview**: Subtasks rank items awaiting your review or reply (including authentication refresh) first, followed by unread failures, other unread results, blocked/waiting/running/not-started tasks, and read history sorted newest completion first. Related chats include side chats and independent branches; branches keep their source conversation and confirmed branch point so you can jump back when matched. Above the parent composer, IrisRail previews up to **2** running or action-needed subtasks and folds remaining items into a collapsible summary with pending-action and unread-failure counts (manual collapse holds for the current run). This strip has its own persistent toggle under **Settings → Composer → Show subtasks above the composer**: turning it off hides the entire row while keeping sidebar lists available. **Full** and **Focus** enable it by default, **Power saver** disables it by default, upgrading carries over a previously disabled subtasks preference, and both entry points can be toggled independently afterward.
- **Chat branches and ask in side chat**: Right-click a sidebar conversation and pick **Create chat branch** to branch from the latest completed turn with a checkpoint and open the independent branch in the **main pane** by default while the source keeps running (wait for the first checkpoint if the first turn is still running; invoke `$branch-return` manually in the branch if installed). Selecting 2–1600 characters in a main conversation shows **Ask in side chat** once when selection finishes (beside native **Cite** where available), appending the quote to an open side chat or creating one and focusing its composer.
- **Row actions and native menus**: Under **Sidebar → Row actions**, choose **Hide** or **Icons + ⋯**, select 0–3 direct **Shortcut icons**, and choose remaining items for the **⋯ menu** in a responsive grid. Narrow rows prioritize T3's native buttons and move overflow icons into **⋯**. Desktop menus follow T3's native styling (including Copy, Snooze, Settle, Regenerate title, and project actions); right-click opens the full T3 menu, and **Append IrisRail actions** controls appended IrisRail entries independently.
- **Drag ordering, status stripes, alerts, and archive undo**: Drag the left stripe to reorder within sortable groups (neighboring rows make room, a bright line marks the drop point, clicking the stripe opens the conversation, `Escape` cancels, and **Alt+↑/↓** moves a focused row; ordering still works with device names or status colors hidden). Left status stripes distinguish running, approval needed, input/plan confirmation, blocked, failure, completed-unread, and a height-matched cyan stripe when waiting for a subagent. With background alerts enabled, mute successful completion alerts per scheduled task in sidebar settings or that conversation's menu while manual runs, approvals, questions, and failures follow existing settings (T3 controls its own notifications). Archiving honors T3's confirmation setting, with an 8-second top Undo banner in paired environments that pauses on hover or focus.

## Everyday workflows and tips

1. **Triaging parallel subtasks**: Scan the up-to-2-item strip above the parent composer to answer review or reply requests without leaving the main thread; if you prefer an uncluttered composer, turn off **Settings → Composer → Show subtasks above the composer** and use the sidebar lists instead. Use **Cmd/Ctrl+click** or **middle-click** whenever you want a full-width view.
2. **Side-chat follow-ups and cleanup**: Highlight text in a long response to ask follow-ups via **Ask in side chat** without cluttering main context; reopen side chats in the right pane from **Related chats**, and clear finished ones with their trash button.
3. **Branching without pausing the main run**: Use **Create chat branch** to test an alternative direction in the main pane while the original thread keeps running, and trace back anytime via **View source conversation**.
4. **Watching long contexts and multi-account quotas**: Keep an eye on the context ring and remaining quota beside the model picker, inspect segment shares and insert `/compact` before auto-compaction, and verify reset pacing and reading age when switching accounts or pools.

## Settings, privacy, and maintenance

<p><img src="docs/images/settings-demo.png" alt="IrisRail settings and connection pairing view rendered in an isolated browser with a fictional host UI and demo data" width="640" /></p>

*IrisRail settings panel rendered in an isolated browser; the host UI, connection states, and counts are fictional demo data.*

Open settings from the gear icon in usage details or the IrisRail card in **T3 Settings → Appearance**. Start from **Full**, **Focus**, or **Power saver**, then adjust individual switches; all preferences are stored in `irisrail.settings.v1`. The settings header includes a globe-icon language dropdown with **Auto / 中文 / English**, updating all IrisRail copy immediately (**Auto** follows the T3 page language).

| Section | Controls |
| --- | --- |
| Composer | Show HUD, subscription quota, context usage, output speed (TPS), cache hit rate, and **Show subtasks above the composer**. |
| Sidebar | Conversation status colors, row actions (Hide / Icons + ⋯, shortcut icons and `⋯` menu), append IrisRail actions, drag to reorder, subtasks and related chats, background alerts, hide local device name, **Idle conversation time** (last run duration / relative time / hidden; Full defaults to last run duration, Focus and Power saver default to relative time; T3 continues showing running timers and unread badges), and scheduled completion alert muting. |
| Subscription quota | Percentage display (remaining / used), HUD Quota Period, current environment accounts with per-account refresh, and custom HTTP quota source (advanced). |
| Local connection | Background daemon, T3 main window, environment connection, custom quota source status, and one-click local pairing. |
| Privacy & Host | Block T3 telemetry, disable background CLI update checks, connections and pairing audit, and deleted-data cleanup and storage compaction. |

### Privacy, connections and pairing, maintenance, and export

- **Telemetry and CLI updates**: Host controls are opt-in and follow T3 by default. Enabling **Block T3 telemetry** intercepts requests to `ingest.t3.codes` and its subdomains from attached desktop windows and sets telemetry opt-out environment variables for future T3 launches. **Disable background CLI update checks** updates only `enableProviderUpdateChecks` in T3's `settings.json`.
- **Connections and pairing**: Located under **Privacy & Host** with verified wide and narrow layouts in both Chinese and English, separately displaying T3's listening interfaces (local loopback only vs. includes a network interface), external relay state, and the count of non-revoked, unexpired pairing grants from non-loopback addresses. Direct reachability still depends on your network and firewall, and grant count does not indicate whether devices are online.
- **Database maintenance**: **Clean & compact** backs up the database to `~/Library/Application Support/IrisRail/backups/` (keeping the two most recent backups), then removes projection details and succeeded or cancelled effect-outbox rows for soft-deleted conversations that have no active runs, preserving tombstones and event watermarks. Progress, pending cleanup count, and outcome appear inline; if the database is busy during compaction, the committed purge stays in place and you can retry compaction when idle.
- **Markdown export**: Enable **Append IrisRail actions** to run **Export Markdown** from the native conversation context menu, or configure it under **Sidebar → Row actions** in **Shortcut icons** or the **⋯ menu** (included in **⋯** by default). IrisRail reads the selected conversation's full history first (preserving roles, timestamps, and code blocks); if history is temporarily unavailable, the currently open conversation can export its visible messages and notifies you of the export scope.

## Upgrade, uninstall, and CLI reference

### Upgrade an existing installation

On the `main` branch of your original checkout, run `git pull --ff-only origin main`. Built artifacts are included in the repository—reload the installation you use:

- **macOS desktop daemon**: Run `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"` to restart the installed daemon. Once ready, run `node bin/irisrail.mjs status` and confirm `version` is `0.8.0` and `daemon` is `ready`.
- **Edge extension**: Open `edge://extensions`, click **Reload** on IrisRail, then refresh the T3 page.
- **Userscript**: Reimport `dist/irisrail.user.js` in your userscript manager to update the script, then refresh the T3 page.

### Uninstall

- **macOS desktop daemon**: Run `node bin/irisrail.mjs disable` to stop and remove the LaunchAgent, then revoke IrisRail pairing in **T3 Settings → Access**.
- **Browser**: Remove the extension or userscript in its manager, then reload T3.

### CLI reference

Run `node bin/irisrail.mjs <command>` from the repository or use the installed `irisrail` executable:

| Command | Behavior |
| --- | --- |
| `irisrail enable` | Installs the current user's macOS LaunchAgent and pairs with the local T3 environment. |
| `irisrail disable` | Stops and removes the LaunchAgent. |
| `irisrail status` | Reports daemon, T3 window, connection, and quota-source state. |
| `irisrail daemon [--port PORT]` | Runs the daemon in the foreground (port `47331` by default). |
| `irisrail daemon render-plist [--output FILE]` | Prints the macOS LaunchAgent plist or writes it to a new file. |
| `irisrail launch` | Starts T3 with loopback debugging after T3 has exited. |
| `irisrail attach` | Loads the runtime into an existing verified debug window for the current document. |
| `irisrail quota-server [--port PORT] [--config FILE] [--management-key KEY]` | Runs the standalone HTTP quota service (port `47331` by default). |
| `irisrail --version` | Prints the version. |
| `irisrail --help`, `irisrail -h` | Shows help. |

## Custom HTTP quota source

Enter a full HTTP(S) URL under **Subscription quota → Custom HTTP quota source (advanced)** in a paired desktop environment; save an empty field to disable it. IrisRail validates **Quota Source v1** JSON responses. T3 can also consume the daemon's `http://127.0.0.1:47331/quota.json` endpoint under **Settings → Providers → Usage providers**.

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

- Window `kind` accepts `session`, `weekly`, `monthly`, or `other`, with `usedPercent` from `0` through `100`.
- Optional `resetsAt` uses a UTC ISO-8601 timestamp. Match `providerInstanceId` to the T3 instance when supplying per-account data. Responses are capped at 1 MiB.
- The standalone `quota-server` accepts a quota JSON file or a config specifying a single `stateFile` or local `provider` module exporting `collect`. Set `IRISRAIL_MANAGEMENT_KEY` to require a bearer token on the compatible GET endpoints `/quota.json` and `/healthz`.

## Performance, privacy, and security

- **Zero dependencies, zero telemetry, low idle overhead**: Zero third-party npm dependencies and zero IrisRail telemetry. Revision long polling and visibility-aware timers target 0% steady-state idle CPU, and Power saver further defers background refresh.
- **Loopback control and outbound boundaries**: The desktop control service and debugging channel bind to loopback `127.0.0.1`. Outbound traffic comes only from T3 itself, local provider CLI probes, or an optional HTTP quota source you configure; web clients read their same-origin T3 data.
- **Credential isolation and window auth**: The daemon stores paired T3 authorization in the macOS Keychain and uses a private user Unix socket for local CLI control. The desktop HTTP API validates `Origin` and short-lived credentials issued to verified main documents; rotated credentials overlap for at most 15 seconds and are revoked when a window closes or navigates away.
- **Sanitized disk cache**: `quota-cache.json` in the IrisRail application support directory has mode `0600` and keeps up to seven days of quota windows, plan labels, credits, and check times. Instance lookup is hashed, and authorization stays in the Keychain.

## Develop and test

```sh
npm run build
npm run check
git diff --check
```

The build writes `dist/ui-runtime.js`, `dist/edge-mv3/`, and `dist/irisrail.user.js`. Tests use synthetic T3 services and pages, temporary state directories, and a separate headless Microsoft Edge profile. Set `IRISRAIL_TEST_EDGE` to the Edge executable path if automatic detection cannot find it.

IrisRail is released under the [MIT License](LICENSE).
