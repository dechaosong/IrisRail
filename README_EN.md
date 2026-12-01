# IrisRail

[简体中文](README.md) | **English**

Unofficial T3 Code add-on putting context usage and multi-account quota beside the composer, and subtasks, related chats, and row shortcuts in the sidebar.

> `v0.8.0` · [MIT](LICENSE) · T3 Code Beta `0.1.13` (protocol `v2`) · macOS (Node.js `22.13+`) / Edge MV3 / Userscript

<img src="docs/images/sidebar-demo.png" alt="IrisRail sidebar subtasks and related chats demo (fictional example)" width="420" />

*Rendered in an isolated browser with fictional titles and states.*

## Quick start

Prebuilt files are included. On macOS, clone and enable the LaunchAgent to pair:

```sh
git clone https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

When needed, `enable` runs `t3 pair` (also in **Settings → Local connection**). Save work before reopening T3 for loopback debugging, and re-run `enable` after moving the repo or switching Node.

In browsers, load unpacked [dist/edge-mv3/](dist/edge-mv3/) at `edge://extensions` or import [dist/irisrail.user.js](dist/irisrail.user.js) (add self-hosted origins in options or `@match`). Open settings from the usage gear or **T3 Settings → Appearance** for presets and **Auto / 中文 / EN**.

## Core workflows

### Context and quota

Beside the model picker, the HUD shows quota and a context ring with live speed and cache rate, folding extras when narrow. Click it for context shares with 65% / 80% compaction markers, throughput trends, and subtask totals plus `/compact`. On desktop, Codex follows the active ChatGPT instance, Antigravity switches Gemini and Claude/GPT pools by model, and custom gateways are marked separately.

### Subtasks

Click a subtask or related-chat count under the parent thread to expand its list. Click an entry to open it in T3's right pane, or use `Cmd/Ctrl+click` or middle-click for full width. Cross-environment tasks open in their target environment. Each subtask shows its provider. Approvals come first, followed by requests for input or authentication and then unread results. To see a preview above the composer, turn it on in **Settings → Composer**.

### Branches and side chats

**Create chat branch** forks a main-pane thread from the latest completed checkpoint while the original continues, with **View source conversation** jumping back. Selecting text in a main thread offers **Ask in side chat** to quote into an open or new side chat, and listed side chats have a confirmed delete button.

### Organizing and exporting

Drag the left status stripe to reorder a thread within its group. Rows move into position before you drop. Use `Alt + ↑ / ↓` to move a thread by keyboard or `Esc` to cancel a drag. In settings, choose up to 3 row shortcuts and customize the `⋯` menu. Drag selected actions or use `Alt + ← / →` to reorder either list. Pinned shortcuts stay dimmed in place in the `⋯` settings. If the sidebar is too narrow to show them, open `⋯` to find the overflow. You can add **Delete conversation** to `⋯`. It follows T3's confirmation preference. Right-click still opens T3's full menu.

You have 8 seconds to undo an archive in a paired environment. Mute a scheduled task's completion alerts individually and still receive requests for input or approval. Choose **Export Markdown** to pick a save location or download the file. The export uses the full history when available. The dialog tells you when it can only export the current thread's visible messages.

<details>
<summary>More screenshots and diagrams (fictional examples)</summary>

<p><img src="docs/images/settings-demo.png" alt="IrisRail settings panel with language switch and host privacy controls (fictional example)" width="520" /></p>
<p><img src="docs/images/composer-guide.webp" alt="Hand-drawn concept diagram of the IrisRail composer HUD (fictional example)" width="720" /></p>
<p><img src="docs/images/sidebar-guide.webp" alt="Hand-drawn concept diagram of a parent thread, subtask, and side chat (fictional example)" width="720" /></p>

*Isolated settings screenshot and hand-drawn sketches using fictional examples.*

</details>

## Privacy and scope

IrisRail uses no third-party npm packages and no telemetry. Local control binds to `127.0.0.1`, keeps pairing auth in macOS Keychain, and sanitizes disk quota cache. Browsers share the sidebar, HUD, and Markdown export, while local multi-account probes, host privacy controls (telemetry blocking, CLI update toggle, pairing audit), and backed-up SQLite cleanup need the macOS daemon.

<details>
<summary>Upgrade, uninstall, and reference</summary>

Upgrade with `git pull --ff-only origin main`. On macOS, restart via `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"` and verify `node bin/irisrail.mjs status` is `ready`, or reload the extension or userscript and refresh T3.

Uninstall on macOS with `node bin/irisrail.mjs disable` and revoke pairing in **T3 Settings → Access**, or remove the extension or userscript.

Set custom HTTP quota URLs under **Subscription quota** (or point T3 to `http://127.0.0.1:47331/quota.json`), with schema and server in [src/quota/schema.mjs](src/quota/schema.mjs) and [src/quota/server.mjs](src/quota/server.mjs).

See `node bin/irisrail.mjs --help` or [bin/irisrail.mjs](bin/irisrail.mjs) for CLI commands, and run `npm run build` or `npm run check` locally.

</details>
