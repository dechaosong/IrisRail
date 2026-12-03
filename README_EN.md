# IrisRail

[简体中文](README.md) | **English**

IrisRail is an unofficial add-on for **T3 Code**. Check context usage and remaining quota beside the composer, follow subtasks from their parent thread, or branch a conversation to explore a different question. An optional macOS daemon adds multi-account quota readings and host privacy controls.

> `v0.9.0` · [MIT](LICENSE) · Zero third-party npm dependencies · Latest verified stable T3 Code release <!-- t3-stable -->`0.1.13`<!-- /t3-stable --> (orchestration protocol `v2`) · macOS (Node.js `22.13+`) / Edge MV3 / Userscript

## Before and after

We opened the same fictional project, *Tide Atlas*, in T3 Code with and without IrisRail. Each pair shows native T3 first and IrisRail second. The screenshots use the Chinese interface. Click any image to see it at full size.

### Which subtask needs my approval?

T3 flags the parent thread when approval is needed and shows thread relationships in the right pane. With IrisRail, expand **Subtasks 3** in the sidebar to see which task needs attention. Codex is waiting for approval to check the map legend, Antigravity is drawing the coastal trail, and the finished tide table is still unread.

<p>
  <a href="docs/images/comparison/sidebar-native.png"><img src="docs/images/comparison/sidebar-native.png" alt="Native T3 sidebar with an approval badge on the parent thread for the weekend tide guide" width="340"></a>
  <a href="docs/images/comparison/sidebar-irisrail.png"><img src="docs/images/comparison/sidebar-irisrail.png" alt="The same sidebar with a provider icon beside each subtask. One task needs approval, one is running, and one has finished with an unread result" width="340"></a>
</p>

<details>
<summary><strong>What usage can I see while drafting a message?</strong></summary>

Beside the model picker, the same draft now shows remaining weekly quota, cache hit rate, and output speed. The ring shows that 27.3% of the context window is in use. Click it to open the usage breakdown.

**Native T3 Code**

<a href="docs/images/comparison/composer-native.png"><img src="docs/images/comparison/composer-native.png" alt="Native T3 composer with the model picker, approval mode, microphone, and send button below the draft" width="694"></a>

**With IrisRail**

<a href="docs/images/comparison/composer-irisrail.png"><img src="docs/images/comparison/composer-irisrail.png" alt="The same draft with 64% of weekly quota remaining, an 83.3% cache hit rate, 50 tokens per second, and 27.3% of context used" width="694"></a>

<details>
<summary>See the usage breakdown</summary>

<a href="docs/images/comparison/composer-detail.png"><img src="docs/images/comparison/composer-detail.png" alt="Usage details showing the context breakdown, tokens used by related subtasks, output speed, and remaining Codex quota" width="452"></a>

</details>

</details>

<details>
<summary><strong>How do I check Antigravity quota from a Codex thread?</strong></summary>

T3 already shows reported quotas under **Usage → Limits**. Both views show the same Codex readings in this example. Once the macOS daemon is paired, IrisRail's **Subscription quota** page also lists both Antigravity model pools. The Claude / GPT pool has 18% left in its five-hour window.

**Native T3 Code**

<a href="docs/images/comparison/quota-native.png"><img src="docs/images/comparison/quota-native.png" alt="T3's Usage Limits view showing 82% of the Codex five-hour quota and 64% of the weekly quota remaining" width="696"></a>

**With IrisRail**

<a href="docs/images/comparison/quota-irisrail.png"><img src="docs/images/comparison/quota-irisrail.png" alt="IrisRail shows the same Codex readings alongside the Antigravity Pro Gemini and Claude / GPT pools. Claude / GPT has 18% of its five-hour quota left" width="580"></a>

</details>

*Captured in an isolated browser using the T3 Code Beta 0.1.13 frontend and IrisRail 0.8.0. The projects, threads, accounts, and quota readings are fictional.*

---

## Core Features

### Composer HUD & Usage Details

<img src="docs/images/composer-guide.webp" alt="Hand-drawn concept diagram of the IrisRail composer HUD (fictional example)" width="680" />

*Hand-drawn concept sketch (fictional example) showing the core metrics beside the composer.*

- **Persistent HUD**: Mounts next to the model picker to display subscription quota, cumulative cache hit rate, output speed over the last 5 seconds (`tok/s`, returning to zero when the run stops), and a context-window progress ring; secondary chips fold away gracefully as width narrows.
- **Usage details popover**: Click the HUD to open the breakdown: context used/limit and composition bar (with a 65% compaction guide, an 80% or model-reported auto-compaction marker, and **`Insert /compact`** once reached—only when the composer is empty), active model and aggregated related-subtask usage, plus a 3-minute throughput chart with one point every 5 seconds. The window average includes idle time. The session average divides output tokens from fully measured, finished main-agent runs by their combined running time. When some runs lack data, the value includes a coverage count such as `3/4 runs`. A dash appears when history is unavailable or no run qualifies. New conversations start at `0 tok/s`. Cache hit rate appears once input usage is available.
- **Account quotas.** See the remaining quota and reset time for each window. Early in a cycle, the card shows when the observation period ends. After 15 minutes of a five-hour window or 8 hours and 24 minutes of a weekly window, each fresh reading estimates when quota will run out or how much will remain at reset. On desktop, readings follow the selected Codex or Antigravity instance. Antigravity shows the **Gemini** or **Claude / GPT** pool for the selected model. You can also switch pools manually. API-key, custom-endpoint, and proxy connections carry a **Custom gateway** label.

### Sidebar Subtasks, Branches & Side Chats

<img src="docs/images/sidebar-guide.webp" alt="Hand-drawn concept diagram of a parent thread, subtask, and side chat (fictional example)" width="680" />

*Hand-drawn concept sketch (fictional example) showing parent threads, delegated subtasks, and side chats.*

The sidebar and composer preview list only subtasks delegated through T3, whether they use the same harness or a different one. Temporary helpers that Codex starts with `spawn_agent` are excluded from both views.

- **Follow progress from the parent thread.** **Subtasks N** shows counts for **to approve**, **running**, and **failed**. Each appears when its count is greater than zero. A successful run clears its running reminder. Opening a failed result clears its failure reminder. Expand the list to see successful results and read status. Side chats and branches appear under **Related chats**.
- **Work through the subtask list.** Amber marks approvals, blue marks running tasks, green marks unread completions and red marks unread failures. The left stripe and gradient background have separate switches. Unread result titles appear in bold until you open them. Hover over **Completed** or **Failed** to check the read status. Requests for a reply or authentication follow running tasks. Blocked and waiting tasks follow unread results. Below the divider, unstarted tasks come first, then read completions and read failures.
- **Find the newest task in each state.** Approvals sort by request time, running tasks by start time, and results by finish time, newest first. Submission time breaks ties. Opening a result moves it to read history, where it keeps its place by finish time.
- **Open subtasks and related chats.** Click an entry in the same environment to open it in T3's right pane. Right-click and choose **Open in main view**, or use `Cmd/Ctrl + click` or middle-click. For a branch, this opens the existing branch thread. Subtask rows show the provider icon, instance initials, and status. A cross-environment task opens in its own environment.
- **Unread side chat replies.** A new progress message or final reply from the assistant makes the side chat title bold and adds a green dot. The dot clears when that message is visible in the active window’s right pane or main view. Branch rows show the branch icon. The parent lists the total number of related chats.
- **Optional composer preview.** Enable it under **Settings → Composer → Above the composer** to show up to two pending or running subtasks above the main composer. Expand the preview to see the rest.
- **Chat branches and side chats.** Fork an independent branch from `latest_stable` and jump back to the branch point via **View source conversation**. Select text in the main timeline and choose **Ask in side chat** to quote it in a side chat. After the first side chat message, right-click its row and choose **Add to chat** to attach a reference to the parent thread's next draft. **Delete side chat** in the same menu asks for confirmation.

### Thread Organization, 20-Action Grid & Export

- **Pointer-following drag reorder**: Drag a row's left status stripe to reorder within its group (with edge auto-scroll, smooth landing, `Esc` to cancel, and `Alt + ↑ / ↓` keyboard reorder). Project-folder order saves to `localStorage` across both desktop and browser; pinned and active section order persists via orchestration commands in paired macOS desktop sessions.
- **Shared 20-action grid**: **Shortcut icons** and **`⋯` menu** share the exact same 20 slots and order across both settings tabs—pick up to **3 shortcut icons**, while **Delete conversation** is `⋯`-menu-only (following T3's delete-confirmation preference). Selected icons stay dimmed in place in the menu tab; dragging a selected action moves its contents with the pointer and updates both views together (`Alt + ← / →` also supported). Overflowing icons move into `⋯` when space is tight and never duplicate T3's native inline row buttons. Right-clicking still opens T3's full native menu, with applicable IrisRail actions appended by default.
- **Thread status and alerts.** The left stripe indicates when a thread is running, waiting for subtasks, blocked, failed, or has an unread completion. It also flags a child's approval, reply, authentication or plan review request, or an unread failure, on the parent. Idle rows show the last run's duration. Paired desktop sessions give you **8 seconds to undo** an archive. Background notifications are off by default. You can mute successful completions for an individual scheduled task.
- **Export Markdown**: Prefers full conversation history from the orchestration API; when only visible timeline messages are readable, the dialog explicitly notes `"Only currently visible messages will be exported"`. Uses the system save picker when available, falling back to browser download.

---

## Architecture & Design

IrisRail has zero third-party npm dependencies; [scripts/build.mjs](scripts/build.mjs) bundles one shared runtime for macOS desktop, Edge MV3, and userscript targets. Data flows through three stages:

1. **Cached preload**: The isolated UI first reads T3's IndexedDB (`t3code:connection-runtime` v5) so the HUD and sidebar render immediately on load.
2. **Two runtime paths**:
   - **Browser path (Edge MV3 / Userscript)**: Verifies protocol `v2` on the open T3 origin, then uses the existing same-origin session over HTTP/WS for snapshots, live server config, forks, and full-history export.
   - **macOS desktop path (optional daemon)**: A user `LaunchAgent` discovers T3 via `DevToolsActivePort`, verifies top-level `t3code://app` main windows before injecting the runtime and main-world bridge, pairs locally via official `t3 pair`, and exposes a rotating-token control API at `127.0.0.1:47331/v1/*`.
3. **How quotas reach the window.** A paired desktop window gets T3 limits, local CLI readings, and optional HTTP source data through `/v1/view`, then displays them by account instance. The daemon's `/quota.json` serves the custom HTTP source's `v1` data and returns an empty account list until a source is configured. Browser installs display quota data from the current T3 site.

| Layer | Paths | Responsibility |
| --- | --- | --- |
| **Shared UI & adapters** | [src/runtime/](src/runtime/), [src/adapters/](src/adapters/) | Shadow DOM HUD, details popover, settings card, row tools, subtask lists, and live `Auto / 中文 / EN` localization. |
| **Main-world bridge** | [packaging/edge/navigation-bridge.js](packaging/edge/navigation-bridge.js), [src/adapters/host-menu.mjs](src/adapters/host-menu.mjs), [src/adapters/right-panel.mjs](src/adapters/right-panel.mjs) | Connects in the page `MAIN` world to T3's router, right-panel store, draft model selection, unread sync, and native context menu (in-context under Userscript). |
| **macOS daemon & CLI** | [bin/irisrail.mjs](bin/irisrail.mjs), [src/desktop/](src/desktop/) | `LaunchAgent` lifecycle, CDP main-window injection, loopback `t3 pair` session, host privacy controls, and SQLite maintenance. |
| **Quota schema & server** | [src/desktop/provider-quotas.mjs](src/desktop/provider-quotas.mjs), [src/desktop/quota-probes.mjs](src/desktop/quota-probes.mjs), [src/quota/](src/quota/) | Multi-account probing, sanitized cache, custom upstream HTTP source, and local `v1` quota endpoint. |

---

## Installation & Usage

Prebuilt bundles are committed in `dist/`, so you can install right after cloning without building first.

### macOS Desktop (Full Feature Set)

**Requirements**: macOS, `/Applications/T3 Code (Beta).app` (orchestration protocol `v2`), Node.js `22.13+`.

```sh
git clone https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

1. `enable` installs and boots the user `LaunchAgent` (`io.github.dechaosong.irisrail`) and invokes official `t3 pair` to connect local T3 (you can also pair later in **Settings → Local connection**).
2. When you enable IrisRail, it connects to T3 or starts it if needed. If T3 is running without a debugging port, **save your work** and choose **Reopen T3**. This prompt appears only when you request activation.
3. Choose **IrisRail Settings → Local connection → Turn off IrisRail** to pause the plugin and keep your preferences. In an attached desktop window, choose **T3 Settings → Appearance → IrisRail → Enable IrisRail** to resume. After a normal T3 launch, open `~/Library/Application Support/IrisRail/Enable IrisRail.command` in Finder or run `node bin/irisrail.mjs resume`.
4. Re-run `node bin/irisrail.mjs enable` after moving the repo folder or switching Node binaries.

**How to verify**:
- `node bin/irisrail.mjs status` prints JSON with `"daemon": "ready"`, `"desktop": "connected"`, `"windows": 1` (or `>= 1`), `"connection": "connected"`, and a non-null `"environmentId"` (`"desktop": "dock"` appears until you confirm reopening T3).
- In T3 Code, the usage HUD appears beside the model picker and sidebar rows show status stripes and hover/focus row shortcuts.

### Edge MV3 Extension (Web / Self-Hosted)

1. Open `edge://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select [dist/edge-mv3/](dist/edge-mv3/).
3. Built-in host permissions cover `https://app.t3.codes`, `http://localhost`, and `http://127.0.0.1`; refresh your T3 tab.
4. For a self-hosted T3 instance, open the extension **Options** page ([packaging/edge/options.html](packaging/edge/options.html)), enter the origin (scheme, host, and optional port, e.g. `https://t3.example.org`), authorize and add it, then refresh that tab. *(Edge host permissions apply to all ports on the chosen scheme and host.)*

**How to verify**: Refresh T3—the HUD (or compact settings gear) appears beside the model picker, and **T3 Settings → Appearance** embeds the IrisRail settings card.

### Userscript

1. Import [dist/irisrail.user.js](dist/irisrail.user.js) into Tampermonkey, Violentmonkey, or a compatible manager (`@grant none`, `@noframes`, `@run-at document-idle`).
2. Default `@match` rules cover `https://app.t3.codes/*`, `http://localhost/*`, and `http://127.0.0.1/*`; add your self-hosted origin if needed, save, and refresh T3.

**How to verify**: Same as Edge MV3—the HUD appears beside the model picker, and settings open from the Usage details gear or **T3 Settings → Appearance**.

### Settings Entry Points & Capability Matrix

Open settings from the gear icon inside **Usage details**, the embedded card at the bottom of **T3 Settings → Appearance**, or **Customize shortcuts…** at the bottom of any row's `⋯` menu.

| Capability | macOS Desktop (with daemon) | Edge MV3 / Userscript |
| --- | :---: | :---: |
| Composer HUD, context breakdown, throughput sparkline & `/compact` | Yes | Yes |
| Sidebar subtasks / related chats, branches, quote to side chat, 20-action grid | Yes | Yes |
| Drag to reorder | Pinned, active & project folders | Project folders only (`localStorage`) |
| Export Markdown, background alerts & per-scheduled-task mute | Yes | Full history & alerts on same-origin `v2` envs |
| 8-second undo archive & direct mark unread | Yes | Native T3 menu / command palette (no undo toast) |
| Local multi-account quota probes (Codex / Antigravity dual pools) & custom HTTP source | Yes | Same-origin T3 quotas only |
| Host privacy controls (telemetry block, CLI check toggle, pairing audit, SQLite cleanup) | Yes | Not available (requires local daemon) |

### Updating IrisRail

Starting with v0.9.0, **Usage details → Update available** opens **Privacy & maintenance → IrisRail updates**. Read release notes, check manually, skip a version, or turn off daily checks here. Checks query the public GitHub repository. On desktop you can also run `node bin/irisrail.mjs check-update`. Only stable releases trigger reminders.

On macOS, **Update now** uses Git to download the published tag, verifies its Git objects and package version, and loads the release from `~/Library/Application Support/IrisRail/releases/` in the open T3 window. The switch is saved after that window reports the new version. A failed activation restores the previous version. For an unpacked Edge extension, follow the steps to update `dist/edge-mv3/`, reload the extension, then refresh T3. Userscript installations update through their script manager.

For the first migration from v0.8.x, update the original installation directory to a stable release that includes the updater. On macOS with the login item enabled, run `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"` to reload IrisRail while keeping T3 open.

### Compatibility after a T3 update

IrisRail tracks stable T3 Code releases. The version at the top is the highest release that passed regression testing and was accepted by a maintainer. Nightly and other prereleases have no compatibility guarantee. [Verified versions](docs/t3-compatibility.json) · [Check history](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml)

GitHub checks for new stable releases daily. For each one, it verifies the official package checksum, runs the full test suite and lists features touched by changes since the previous verified release. In a disposable environment, the checks read threads and SQLite state from the released server. They open the composer HUD, switch between two sample accounts, open a child in the native right panel and verify the downloaded Markdown on disk.

Live subscription readings, macOS Keychain, desktop daemon injection and the system save dialog still need a desktop check. Failed runs share one issue per version. After a fix, maintainers can rerun a tag under **T3 stable compatibility → Run workflow**. A passing new release opens a documentation PR for review and merge. If GitHub shows **Approve workflows to run**, select it to start the PR checks.

---

## Key Configuration

<img src="docs/images/settings-demo.png" alt="IrisRail settings panel with language switch and host privacy controls (fictional example)" width="520" />

*Rendered in an isolated browser with a fictional grant count and database size.*

Choose **Auto / 中文 / EN** in the header. The default, `Auto`, checks the T3 page language, T3 client settings and browser locale in that order. The preset dropdown shows the preset matching your feature settings or **Custom** for other combinations. Switching presets preserves your language, shortcut order and quota display preferences.

| Preset | Best for | Differences |
| --- | --- | --- |
| **Full** (default) | Everyday full setup | Shows quota, output speed, cache hit rate, row tints, left status bars, row actions and related subtasks. Idle rows show the last run duration and local device names are visible. |
| **Focus** | Lower visual noise | Keeps quota, status bars and subtasks. Turns off TPS, cache rate, row actions, drag reorder and right-click additions. Idle rows show relative time. |
| **Power saver** | Lower background work | Enables `powerSave`, turns off all features and live polling clocks, keeping only a minimal settings trigger. |

| Tab | Representative Setting | Default | Options & Notes |
| --- | --- | --- | --- |
| **Composer** | HUD metrics (quota / context / TPS / cache) | Quota, TPS and cache **on**, context **off** | Turning all off leaves a compact settings gear. |
| **Sidebar** | Row actions (`actions`) & action grid | **On** (`Icons + ⋯`) | The shortcuts are Archive, Mark unread and Create chat branch. The `⋯` menu offers Rename, Pin, View subtasks, View related chats, View source conversation and Delete, in that order when applicable. |
| **Sidebar** | Idle conversation time (`idleTime`) | `Last run duration` | `Last run duration` / `Relative time` / `Hide` (T3 running timers and unread badges stay intact). |
| **Sidebar → Subtasks and related chats** | Sidebar list, left status stripe, gradient background, unread side chat dots | **On** | Each has its own switch. The stripe and background can both be on. |
| **Composer → Above the composer** | Show subtasks above the composer (`composerSubtasks`) | **Off** | Preview subtasks above the main composer. |
| **Composer → Side-pane composer** | Usage in side chats and subtasks (`sideUsage`) | **On**, off in Power saver | Click the HUD beside the right pane's model picker to inspect the child conversation's usage, refresh it or jump to this switch. On narrow panes, context takes priority, followed by account quota and cache hit rate. |
| **Sidebar** | Background alerts (`notify`) | **Off** | Fires only when backgrounded and not covered by T3's native notifications; mute successful completions per scheduled task. |
| **Sidebar** | Show left status bar (`rowStripe`) | **On** | Fits each conversation header. Row tints and drag reordering have separate switches. |
| **Sidebar** | Hide the local device name (`hideLocalMachine`) | **Off** | Enable to hide the device label on local rows. |
| **Subscription quota** | Percentage display / HUD period | `Percent remaining` / `Weekly Only` | Switch to `Percent used`; periods: `5h + Weekly`, `Weekly Only` (falls back to 5h), or `Auto Alert`. |
| **Subscription quota** | Account quotas | Current environment, reset times shown | Turn off reset times to hide them. IrisRail remembers the choice. On desktop, view accounts in the paired local environment from any local chat. Filter or refresh by provider. Antigravity lists Gemini and Claude / GPT separately. Selecting a remote environment shows where to view its quotas. Browser installs use readings from the current T3 site. |
| **Subscription quota** | Custom HTTP quota source | Unconfigured | Supply missing windows by `providerInstanceId`. Saving verifies the source. Successful and failed reads are cached for 30 seconds and can be retried immediately. Settings show the domain. Removing a source clears its supplemental readings. |
| **Local connection** | Connection diagnostics | Expanded | See the status of the local service, desktop window, environment pairing and T3 network listener. |
| **Privacy & maintenance** | Access grants, telemetry, model tool updates and storage | Inherits host settings | Open T3’s authorized client list. Storage shows database size and the number of deleted conversations with remaining records before cleanup, then reports the space reclaimed. |

---

## Privacy, Data & Scope

- **T3 Code** handles conversation execution, model calls, sign-in and host telemetry. IrisRail is an independently maintained, unofficial add-on with no telemetry or third-party npm dependencies of its own.
- **Not a blanket offline tool**: Actual local and outbound traffic depends on enabled features:

| Path | Destination | Trigger & Scope |
| --- | --- | --- |
| **Desktop pairing & sync** | Local loopback T3 (`127.0.0.1` / `localhost` / `[::1]`) | Loopback-only via official `t3 pair` with minimal scopes (`orchestration:read`, `orchestration:operate`, `diagnostics:read`). |
| **IrisRail updates** | Public GitHub release metadata | Daily while IrisRail is active, or on manual check. Only **Update now** downloads a desktop release. |
| **Browser same-origin sync** | Open T3 site | Edge / Userscript uses the page's existing session (`credentials: "same-origin"`) on verified `v2` origins. |
| **Local quota probes (macOS daemon)** | Local `codex` / `antigravity` CLIs & their upstream APIs | Non-proxy / non-API-key instances only; Antigravity runs headless with browser-launch blockers, while the CLIs themselves query their provider services. |
| **Optional custom URL & external link** | User-configured HTTP(S) URL / `chatgpt.com` usage page | Custom quota URL is off by default (credential-free `GET` when set); the ChatGPT usage link is rendered only when Codex limits are unavailable and opens only when clicked. |
| **Host privacy controls (macOS daemon, opt-in)** | Local windows, `launchctl`, T3 `settings.json`, `statev2.sqlite` | **Block T3 telemetry** blocks `ingest.t3.codes` and `*.ingest.t3.codes` in attached desktop windows and sets `DO_NOT_TRACK=1`, `T3CODE_TELEMETRY_ENABLED=false`, and `T3CODE_OTEL_SDK_DISABLED=true` (restoring prior values when turned off); it **does not guarantee blocking other host or provider traffic**. SQLite cleanup creates a `0600` backup first (retaining up to 2 recent backups) and removes only non-running soft-deleted thread details. |

- **Local security & native trade-offs**:
  - The daemon binds only to `127.0.0.1` (default port `47331`); `/v1/*` validates `Host`, `Origin: t3code://app`, and a rotating 32-byte per-window `x-irisrail-window` token (`90s` TTL, rotated every `40s`). CLI commands use a `0600` Unix socket (`control.sock`) inside a `0700` state directory.
  - CDP attachment enforces a strict top-level `t3code://app/*` main-window allowlist (skipping preview, picture-in-picture, OAuth, login, pair, and guest windows). Note the native trade-off: attaching on macOS relies on launching T3 with `--remote-debugging-port=0`, which exposes a loopback debugging port reachable by other local processes under the same macOS user that can read `DevToolsActivePort`.
  - The T3 Bearer pairing token lives in macOS Keychain (never in page `localStorage`). Quota caches strip `@`-containing email labels, and notification bodies mask email addresses.

<details>
<summary>Local storage keys & daemon files reference</summary>

- **macOS Keychain**: service `io.github.dechaosong.irisrail.environment`, account `local-t3`.
- **Browser `localStorage`** holds `irisrail.settings.v1` (preferences), `irisrail.folderOrder.v1` (project folder order), `irisrail.relationRead.v1:*` (subtask read markers) and `irisrail.quotas.cache.v1` (sanitized quota cache). `irisrail.sideChatRead.v1:*` records the ID and update time of the last seen assistant reply for each environment and side chat.
- **macOS daemon directory** (`~/Library/Application Support/IrisRail/`, `0700`): `control.sock`, `quota-cache.json` (7-day retention), `quota-source.json`, `host-privacy.json`, `activation.json` (activation state and prompt appearance), `Enable IrisRail.command`, `backups/` (`0600`, up to 2 recent `statev2.sqlite` backups).
- **LaunchAgent plist**: `~/Library/LaunchAgents/io.github.dechaosong.irisrail.plist`.

</details>

---

## Upgrade, Uninstall & Development

- Open **Privacy & maintenance → IrisRail updates** to upgrade. See “Updating IrisRail” above for the first migration and instructions for your installation.
- **Uninstall**:
  - On macOS, turn off **Block T3 telemetry** in **Settings → Privacy & maintenance** if you enabled it. This restores the `launchctl` environment variables. Run `node bin/irisrail.mjs disable`, then revoke `IrisRail` in **T3 Settings → Sharing & access → Authorized clients**. You can also remove `~/Library/Application Support/IrisRail` and the Keychain item.
  - Edge / Userscript: remove the extension or userscript and refresh T3.
- **Development & verification** (Node.js `22.13+`; browser tests require Microsoft Edge, configurable via `IRISRAIL_TEST_EDGE`):
  ```sh
  npm run build   # Rebuilds dist/ui-runtime.js, dist/irisrail.user.js, and dist/edge-mv3/
  npm test        # Runs node --test test/*.test.mjs
  npm run check   # Runs build followed by the full test suite
  ```

Contributions from forks are welcome. Open a PR against `main` and include rebuilt `dist/` files when your change affects them. Merging requires approval from `@dechaosong`, a matching distribution build, and a passing macOS test suite, including Edge.

<details>
<summary>CLI commands & standalone HTTP quota server reference</summary>

- Full CLI help: `node bin/irisrail.mjs --help` (`enable`, `disable`, `status`, `daemon`, `daemon render-plist`, `launch`, `attach`, `quota-server`, `--version`; see [bin/irisrail.mjs](bin/irisrail.mjs)).
- Run the local HTTP quota server standalone (defaults to `http://127.0.0.1:47331/quota.json`, plus `/healthz`):
  ```sh
  node bin/irisrail.mjs quota-server [--port 47331] [--config FILE] [--management-key KEY]
  ```
  `--config` accepts direct `v1` quota JSON, `{ "stateFile": "..." }`, or `{ "provider": "./provider.mjs" }` exporting `collect`; optional Bearer auth via `--management-key` or `IRISRAIL_MANAGEMENT_KEY`. See [src/quota/schema.mjs](src/quota/schema.mjs) and [src/quota/server.mjs](src/quota/server.mjs).

</details>

---

## License & Notice

- Repository source code is licensed under the [MIT License](LICENSE).
- **T3 Code** and the third-party brand names and marks bundled in [src/runtime/providers/](src/runtime/providers/) (`codex.svg`, `claude.svg`, `antigravity.png`) are used solely to identify the corresponding host or model providers inside the UI. They remain the property of their respective owners, are **not sublicensed under this project's MIT license**, and do not imply any official affiliation, endorsement, or trademark authorization.
