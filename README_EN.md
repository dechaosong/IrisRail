<h1 align="center"><img src="docs/images/overview/irisrail.png" width="48" height="48" align="absmiddle" alt=""> Iris <sub>for T3 Code</sub></h1>

<p align="center">An unofficial add-on for T3 Code. Track subtasks in the sidebar, see live quota, cache and speed in the composer, and check account limits and model usage on Mac and iPhone.</p>

<p align="center"><a href="#macos-desktop">Install on macOS</a> · <a href="docs/ios-widgets/SCRIPTABLE_EN.md">iPhone widgets</a> · <a href="#edge-extension">Edge extension</a> · <a href="#userscript">Userscript</a><br><sub><a href="#native-t3-vs-iris">Feature comparison</a> · <a href="#updates-recovery-and-uninstall">Updates &amp; uninstall</a> · <a href="#data-permissions-and-security">Privacy &amp; permissions</a> · <a href="README.md" lang="zh-CN">简体中文</a></sub></p>

[Stable release v3.3.7](https://github.com/dechaosong/IrisRail/releases/tag/v3.3.7) · Tested with stable T3 Code <!-- t3-stable -->`0.1.18`<!-- /t3-stable --> · [MIT license](LICENSE)

**New in v3.3 · [Collaboration history and direct discussions](#collaboration-and-the-menu-bar)**. Follow each question, revision and recheck by topic. Select **Read direct messages** to see the original exchange. Collaboration and the menu bar remain off by default.

The add-on has been called **Iris** since v3.2. The repository, CLI, data directory and Scriptable filenames are unchanged. Existing T3 pairings may still say IrisRail.

## Account quotas and iPhone widgets

On a paired Mac, open **Iris Settings → Usage statistics**. **T3 sessions** opens first. Enable **Accounts** to see five-hour and weekly balances and reset times. Click a name to edit it.

For more detail, use the gear to enable **Record quota history**, **Codex daily reports** or **Tokens and models on this Mac**. **Daily reports are off by default.** Once enabled, daily and local reports load when you expand them in Accounts. Phone sync has its own settings. Upgrades keep your selections.

![Accounts with optional reports enabled, using sample data](docs/images/features/en/account-usage.png)

| Weekly limits for Codex and Gemini | Today's local tokens and seven-day trend |
| --- | --- |
| ![Remaining weekly quotas and reset times for two pools](docs/images/features/en/widget-quota.png) | ![Today's tokens by model and the seven-day trend](docs/images/features/en/widget-usage.png) |

These **Phone widget (Beta)** previews show medium widgets with sample data. Choose from three sizes and sync up to four accounts. You can name two Codex accounts and show them side by side.

1. Install [Scriptable](https://scriptable.app/) on iPhone. On one personal Mac, open **Usage statistics → Phone widget**, choose the accounts, data and Scriptable folder in iCloud Drive, then click **Enable and sync**. No code signing or T3 Connect required.
2. Add two Scriptable widgets on iPhone and select **IrisRail** for both. With Codex and Antigravity (AGY) synced, leave the first **Parameter** blank for weekly limits. Enable local tokens in the sync settings and enter `usage` on the second widget for model usage. You can also choose accounts, pools and periods on Mac and copy the parameter.

Optional automatic sync writes about every five minutes while the Mac is awake and T3 is running and paired. iOS schedules widget refreshes. Previewing never exports data. [Setup, parameters, CLI and how to stop sync](docs/ios-widgets/SCRIPTABLE_EN.md)

## Side-by-side preview

These screenshots use T3 Code 0.1.15 with sample conversations and fictional accounts. Click an image to see it at full size.

### 1. Sidebar: subtasks, related chats and status markers

| Native T3 | With Iris |
| --- | --- |
| [![Native sidebar showing a status badge on the parent thread](docs/images/compare/en/sidebar-native.png)](docs/images/compare/en/sidebar-native.png) | [![Enhanced sidebar expanding delegated subtasks and related chats under the parent thread with status stripes, tints and unread bolding](docs/images/compare/en/sidebar.png)](docs/images/compare/en/sidebar.png) |

Expand delegated subtasks and related chats directly beneath the parent thread. Collapsed rows summarize pending approvals, running tasks and unread failures, while conversations and subtasks get independent status tints and left stripes.

### 2. Composer: live quota, cache hit rate and output speed

**Native T3**

<a href="docs/images/compare/en/composer-native.png"><img src="docs/images/compare/en/composer-native.png" width="720" alt="Native composer showing the draft, model picker, approval mode and send button"></a>

**With Iris**

<a href="docs/images/compare/en/composer.png"><img src="docs/images/compare/en/composer.png" width="720" alt="Enhanced composer showing remaining subscription quota, input cache hit rate and 5-second output speed next to the model picker"></a>

Live quota, cache hit rate and five-second output speed sit next to the model picker. Click any reading to open context usage, the three-minute speed chart, combined subtask totals and session analysis.

### 3. Quotas: native limits page vs. Iris account overview

| Native T3 | Iris account overview |
| --- | --- |
| [![Native T3 quota limits page](docs/images/compare/en/quota-native.png)](docs/images/compare/en/quota-native.png) | [![Iris account overview comparing Codex and Antigravity accounts and model pools with reset times, reset cards and available credits](docs/images/compare/en/accounts.png)](docs/images/compare/en/accounts.png) |

On a paired Mac, open a single account overview from any local thread to compare Codex accounts (5-hour/weekly limits, reset-card expiry dates and available credits) alongside Antigravity model pools (Gemini and Claude / GPT), with provider filtering and per-account refresh.

## Native T3 vs. Iris

| Area | Native T3 | Added by Iris |
| --- | --- | --- |
| **Sidebar & thread actions** | Filter threads by environment, see groups and timers, toggle the active thread’s read status, and use **Copy link** or **Copy other** in the context menu. Choose how device names and icons appear under **Settings → Appearance → Sidebar thread rows → Customize**. | Expand subtasks and related chats under their parent. Collapsed rows count pending approvals, running tasks and unread failures. Adjust status tints and stripes independently, highlight project headers, choose up to three row shortcuts, and reorder threads by drag or keyboard. |
| **Side chats & branches** | Use `/fork` to branch from the last completed reply. Start a side chat from selected text, add it to the main chat or delete it. Open subtasks in the right pane. | Groups side chats and branches under the parent thread in the sidebar, marks unread side-chat replies (bold + green dot), creates chat branches from the latest stable checkpoint with one click to return to the source thread, and shows each side chat or subtask’s own context, quota and cache readings in the right pane. |
| **Composer & usage** | Choose a model and approval mode. View usage, cache and plan limits in thread details. | Live quota, cache hit rate, five-second output speed and optional context ring beside the model picker; details popover with context percentage, `/compact` helper, three-minute throughput chart, related subtask totals and optional per-reply token breakdown; standalone **Session analysis** and **Usage statistics**. |
| **Subscription quotas** | View provider limits and connect your own quota service under **Settings → Agent providers → Add HTTP source**. | Compare accounts and model pools on a paired Mac, see individual Codex reset-card expiry dates and available credits, and forecast usage per window. Antigravity supports opt-in activation after reset for each pool. |
| **Turn details** | Turn messages, tool calls, native collapsing for failed and earlier interrupted turns, and history pagination. | Opt-in toggle (off by default): automatically load earlier turns page by page in long threads. |
| **Open in system browser** (macOS desktop) | **Open in system browser** for HTTP(S) links inside messages. | Adds the same action to `.html` / `.htm` files in messages and to web and HTML file tabs in the right pane; opens local HTML from its original path on a paired Mac (preserving relative styles, scripts and images), and keeps the current tab selected when right-clicking a background tab. |
| **Desktop maintenance & privacy** (macOS desktop) | Manage authorized clients and choose a level under **Settings → General → Privacy & telemetry**. Control background checks for model tools in **Settings → Maintenance → Provider update checks**. | Update Iris in the current window with automatic rollback, review local connections, network listeners and external access grants. |

## Key features

### Collaboration and the menu bar

Enable **Iris settings → Composer → Collaboration and receipts**. While disabled, Iris skips the collaboration UI and delegation summaries.

Open **Collaborate** in the main composer. Let the current conversation assign work or pick roles and edit responsibilities. For a worker or independent verifier, browse T3 favorites, filter by account or search across models. Choose a reasoning level and service tier where supported. The main conversation keeps its model and permissions. Project plans save only roles, model choices, their options, discussion and verification preferences.

**Discussion** is available for automatic assignment or at least two new members. New plans let two workers discuss disagreements directly for up to two rounds in total. Each round is one question and one reply. Choose one round or relay via the lead instead. Saved plans without this preference still use the lead. Direct messages can start new runs and use quota. References, resumed conversations and independent reviewers are excluded. The editable prompt requests these limits. Execution depends on T3 and the members.

An existing thread is a reference by default. Continuing it reuses its context and consumes quota. Append the instructions to your draft and review them before sending. The current conversation coordinates work and checks the result through T3. Delegation receipts appear beside replies.

Choose **Collaborate → Collaboration log** in the composer to revisit an earlier round, or open the log alongside an active collaboration or completed reply.

- **Findings & revisions** opens with a discussion timeline per topic. Expand long notes in place or select a version to compare adjacent submissions and see each reviewer's comments on the specific version. Select a member's note to read its assignment, follow-ups and reply. Back restores your place. Expand the revision history for the original reports. Lead acceptance requires an explicit final statement for the latest submission and a complete history. Duplicate submissions of the same version and truncated reports leave acceptance unconfirmed. Untagged reports retain individual excerpts. Text matches only highlight possible corrections or quotations.
- **Members** shows each member's runs on the same timeline. If timestamps are incomplete or runs overlap within one row, it shows their order only. Select a bar or use the arrow keys, then choose **See this exchange**. The timeline also appears on the first tab for older rounds without version notes. Separate threads using the same model stay separate. Tasks without a child thread keep their own entries.
- **Exchanges** supports member and keyword search. Start from **Read direct messages** for the full round, or choose **See both sides** for a pair across runs. Exact topic and version tags link to the revision history. Sender identities come from received messages. Explicit relays stay attributed to the lead. Chronological order alone does not establish a reply. Click a count to isolate assignments, follow-ups, replies or direct exchanges between members. Click again to clear. Expand a message for its source. When history is incomplete, “—” means unknown and “+” marks a lower bound. Iris reads child histories on demand in this tab, only in the current environment. It excludes messages it cannot link to the selected round and releases the log on close.

New drafts ask members to report each change on a separate line using `【协作｜topic｜version｜action】finding and evidence`. Member actions are 提交, 质疑, 回应, 退回, 修订, 撤回 and 复验通过. The lead uses 验收通过 or 待确认 in the final reply. Earlier reports remain readable. Iris never infers acceptance from prose, stores a separate chat history or makes an extra model call.

Enable **Iris settings → Local connection → macOS menu bar** to show provider icons and readings without names. It is off by default. Click the menu for quota bars, reset times and token details.

- **Iris flower** defaults to Static and stays beside pinned subscriptions. Animated gently opens the petals while the current conversation works. It pauses when the conversation finishes or waits for input, in power-saving mode and when macOS Reduce Motion is on. Hidden keeps only the selected readings and provider icons. A static flower remains when there is nothing else to click.
- **Refresh interval** offers 1, 2, 5 or 10 minutes. The default is 5 minutes. New readings from T3 appear immediately. If the icon disappears after sleep or the menu bar helper exits unexpectedly, Iris restores it as soon as an authorized T3 window is available. You can leave the setting on without waiting for the next quota refresh.

- **Quota source** follows the current model by default. Pick **Choose sources** to pin multiple accounts or pools, including Codex, Antigravity Gemini and Antigravity Claude / GPT. The first three appear in selection order. Click the icon for all sources and reset times. Pinned sources keep the last reading for the same account and pool during refresh, reconnection or after a reset. Click the icon to see **Previous** beside the period. A dash means no matching reading is available.
- **Subscription names** can be edited with the pencil under **Selected**. Enter up to 16 characters or save a blank name to restore the default. A single Codex subscription appears as Codex. Numbers distinguish matching defaults when several are selected. Names apply only to this Mac’s menu bar and its settings. Login names stay in settings. Unchecking a subscription clears its custom name and period preferences.
- **Display** 5h, 7d and today’s tokens in any combination. Toggle 5h and 7d separately for each subscription in the dropdown, or turn both off to show just its icon. Hide the period labels to keep only percentages, with 5h first and 7d second.
- **Pinned Antigravity subscriptions** keep their pools, names and periods when credentials renew for the same verified T3 login. Switching accounts requires a new selection. Existing pins upgrade automatically if their original binding is still valid. Uncheck and reselect an unavailable pin if the old login cannot be verified.
- **Percentages** follow Quotas by default. Choose remaining or used for the menu bar independently.
- **Today’s tokens** appear as a compact total such as Σ105.2M and require separate local usage access. The total covers authorized input and output since local midnight, counting cached input once.

Enabling the icon uses Xcode Command Line Tools to build a local AppKit helper. Turning it off stops the helper. No additional login item is needed.

### Session analysis and usage statistics

Click the reading beside the model picker and choose **View session analysis** to inspect the active conversation (or the side chat / subtask when opened from the right pane). Choose **All session usage** or open **Iris Settings → Usage statistics** to compare all sessions across the current environment (including active, archived and subtask sessions by default, with an archive scope filter).

| Session analysis | Usage statistics |
| --- | --- |
| [![Session analysis showing turn-by-turn context growth with drill-down into input composition and tool outputs](docs/images/features/en/session-analysis.png)](docs/images/features/en/session-analysis.png) | [![Usage statistics summarizing daily input, weighted cache hit rate and per-session totals by date, project and model](docs/images/features/en/usage-statistics.png)](docs/images/features/en/usage-statistics.png) |

- **Session analysis**: select any point on the **Overview** context chart to see window usage and growth since the previous comparable turn. Open **Turns & tools** to inspect input, cache reads, output and recorded command output text (categories inferred from visible text are marked as estimates; tool output sizes are in bytes). Compare cache hits and recorded compactions in **Cache & compaction**, or click **Load full history** when a recent snapshot is missing earlier turns.
- **Usage statistics** supports date, archive scope, project and model filters, defaulting to all active and archived sessions. Reopening the page shows saved totals first and reads new or changed sessions. **Coverage** lists counted complete and partial main-model receipts (including interrupted or failed turns that recorded token usage) alongside cache readings. The hit rate is weighted by input tokens. Select a day and a session to jump to its largest comparable context increase that day. Going back preserves your filters. Switch from **Recent snapshots** to **Full history** for older turns.

### Which usage report should I use?

| Question | View | Coverage |
| --- | --- | --- |
| Which project or session used the most? | **T3 sessions** | Sessions and subtasks in the current T3 environment. Filter by project, date or model. |
| How many tokens did each model use on this Mac? | **Accounts → Tokens and models on this Mac** | Authorized local Codex and AGY records, potentially including other clients. Complete results are cached for five minutes. Optional Magpie and Kaboo checks keep overlapping records out of the total. |
| How much quota is left across accounts? | **Accounts** | Five-hour and weekly balances and reset times by account and model pool. Activity on other devices can affect the same pool. Assign names and optionally chart the past 24 hours or seven days. |
| How much did a Codex account use each day? | **Accounts → Codex daily reports** | Enable **Codex daily reports** to view 7, 30 or 90 days by provider report date. Reports can lag and are cached for an hour after a successful read. |

A single request can appear in T3 sessions, local logs and daily reports. **Do not add these totals.** Several Macs can each check the same account balance. Local model totals cover one Mac, and the phone reads the summary from the Mac that publishes it.

### Live throughput, per-reply usage and right-pane readings

- **Output speed**: the **5-second rate** estimates streaming main-chat output and calibrates once receipts arrive, returning to zero when idle for five seconds or after a run ends. The **3-minute average** includes idle time. The **session average** counts only finished main-agent runs with complete receipts and shows coverage when data is partial.
- View **context usage** in the details panel or enable the composer context ring. A new conversation shows `0%` while you draft and send your first message. The ring updates in place when the first usage reading arrives. At the 65% reference line or the model’s reported auto-compaction threshold, **Insert /compact** places the command into an empty draft for you to send.
- **Per-reply usage**: off by default. Enable **Show token usage per reply** under **Iris Settings → Composer → Below replies** to show each finished reply’s main-model token total beside its timestamp, with a click-through breakdown of input, cache reads, output and duration.
- **Right-pane readings**: a side chat or subtask displays its own context and cache readings in the right pane while quota follows the selected account. As the pane narrows, it prioritizes context, then quota, then cache.

### Cross-account quotas and post-reset activation (macOS desktop)

- **Codex reset cards & available credits**: model-pool percentages, reset-card counts and available credits are shown separately; available credits appear only when reported by T3 or the provider (including an explicit `0`). With **Show reset times** enabled, a paired Mac queries Codex for each card’s local expiry date and time zone (“No expiry” when explicitly unlimited; browser installs use T3’s count and earliest expiry).
- **Usage forecasts** start after 5% of the window has elapsed, or 15 minutes for a five-hour window and 8 hours 24 minutes for a week. API keys, proxies and custom endpoints appear as **Custom gateway**. If a card asks for permission, enable **Usage access** for that instance in **T3 Settings → Agent providers**.
- **Custom HTTP quota sources** are configured in T3. Iris matches `providerInstanceId` to the account and fills missing windows. Existing Iris sources still support reads, retries and removal. To migrate, add the same endpoint in T3, confirm its readings on the native limits page, then remove the legacy source in Iris.
- Under an Antigravity account, expand **Activate quota windows after reset** to enable **7 days** and **5 hours** independently for the Gemini and Claude / GPT pools. All switches start off. Both windows use the same Scratch conversation for each account and pool. Simultaneous resets send one message. If you archive or delete that conversation, the next activation starts a new one. The quota card updates when the provider reports a new reset time.

### Sidebar customization, presets and turn details

Open **T3 Settings → Appearance → Iris** or click the gear icon in Usage details. Interface language supports Auto, Chinese and English.

| Preset | Best for |
| --- | --- |
| **Full** (default) | Row shortcuts, status stripes and tints, last run duration, plus quota, cache and output speed beside the model picker. |
| **Focus** | Keeps quota, thread status and related chats; hides cache, speed and row shortcuts, and turns off drag reordering and extra context-menu items. |
| **Power saver** | Hides enhancements and pauses live sampling while keeping Settings accessible. |

- **Appearance & row shortcuts**: adjust status tint and left-stripe strength independently from 25% to 175% (default 100%) for conversations and subtasks, optionally apply subtask colors to side chats and branches, and optionally enable **Highlight project headers** (off by default, preset or custom colors). The default shortcuts are Archive, Mark unread and Create chat branch. Up to three icons fit on a row. Extras move into `⋯`. New installations show subtasks, related chats and the source conversation when applicable. You can add Rename, Pin and Delete. Saved choices keep their order. The context menu adds a source entry only when a fork point is available.
- **Create chat branch** keeps your current view if you switch conversations while the branch is being created. Click **Open branch** when the notification appears. If confirmation is lost, choose **Create chat branch** again on the same conversation in the same window. Iris looks for the original branch in the sidebar and retries the same request if needed.
- **Copy and export** can each be assigned to a row icon or the `⋯` menu. **Copy link** copies the thread link directly. **Copy other** opens T3’s menu for the thread ID, path and branch name when available. Existing **Copy** shortcuts become **Copy other**. **Export Markdown** uses the full history when available and indicates when it could only export visible messages.
- **Batch recovery** is off by default. On a paired Mac, enable **Sidebar → Failure recovery → Sidebar failure banner and batch recovery**. When at least two top-level failed threads qualify, open the banner to inspect them, **Try 1 first**, or resume the selection. Hiding the local environment closes the panel and clears the selection. Iris rechecks each thread before sending and skips threads waiting for approval, input or an action such as signing in.
- Drag the left stripe or press `Alt + ↑ / ↓` to reorder conversations within a group. On a paired desktop, drag a conversation from its folder into the pinned section to pin it. Drag it back to a specific spot in its project to unpin it. Drop on a collapsed project heading to restore its usual order, or hover to open the folder and choose a spot. Expanded subtasks and side chats move with their parent. If you release over a different folder, the conversation stays pinned and a notification names its folder.
- **Threads on linked machines** use the same status colors and stripes as local threads. On T3 0.1.18 desktop, Iris uses T3’s existing connection to retrieve omitted subtasks for the open thread and visible sidebar rows. It shows counts, the list and total duration once the data is complete. Otherwise it keeps the native timestamp and hides incomplete totals. With permission to operate on conversations, you can create a branch on the same machine from the latest completed checkpoint without pairing again.
- On desktop, Iris gives you 8 seconds to undo a local archive. For threads on another machine, Archive and Mark unread use the T3 context menu for that row. T3 handles confirmation and any undo option. Two opt-in switches under **Sidebar** (both off by default) add a confirmation before archiving local threads tied to scheduled tasks, and show cross-environment badges in the sidebar with remote official quota fallback when viewing linked environments. Silent scheduled checks skip completion alerts and unread badges.
- **Background alerts** are off by default. When enabled, Iris supplements T3 system notifications with alerts such as sign-in refreshes and questions from subtasks. If T3 system notifications are off, Iris can alert you to approvals, questions, tasks that need your action, failures and ordinary completions. Iris respects T3’s “Only when needed” setting and skips successful scheduled runs.
- **Turn details** (**Composer → Turn details**, off by default and preserved across preset changes): **Automatically load earlier turns** fetches older turns page by page via T3 history pagination.
- **HTML files and browser tabs** (**Composer → HTML files and browser tabs**, on by default): controls the extra macOS desktop **Open in system browser** entry on `.html` / `.htm` message files and right-pane web or HTML tabs. HTTP(S) links in messages always use T3’s native menu.

## Installation

All three installs share the sidebar, composer HUD, session analysis and T3 session statistics. Choose **macOS desktop** for local and account reports, iPhone widgets, opening local HTML at its original path, in-window updates and local maintenance. Browser installs read the usage data supplied by the open T3 site.

### macOS desktop

You’ll need Git, **Node.js 22.13 or later**, and T3 installed at `/Applications/T3 Code (Beta).app` ([Download T3 Code](https://github.com/pingdotgg/t3code/releases)). From a directory where you plan to keep the checkout, run:

```sh
git clone --depth 1 --branch v3.3.7 https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
```

Open any T3 thread and click the usage reading beside the model picker to confirm it is active.

In **Iris Settings → Local connection**, turn on **Activate Iris automatically when T3 starts** (off by default). If T3 starts without a local debugging port, Iris will quit and reopen it once just after launch, even in the background. With this option off, Iris prompts at most once if T3 is in front shortly after launch. You can choose **Later**.

**Iris didn’t start?** Press `⌘ Space`, search for **Iris** and open it. Save your work, then choose **Reopen T3** if prompted.

### Edge extension

1. Download and unzip [irisrail-edge-v3.3.7.zip](https://github.com/dechaosong/IrisRail/releases/download/v3.3.7/irisrail-edge-v3.3.7.zip) (or use [dist/edge-mv3/](dist/edge-mv3/) directly from a local clone).
2. Open `edge://extensions`, turn on **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`.
3. Refresh T3.

### Userscript

Import [irisrail.user.js](https://github.com/dechaosong/IrisRail/releases/download/v3.3.7/irisrail.user.js) (or [dist/irisrail.user.js](dist/irisrail.user.js) from a local clone) into Tampermonkey or Violentmonkey, then refresh T3.

### Self-hosted sites

Both browser installs cover `https://app.t3.codes` and local HTTP pages on `http://localhost/*` and `http://127.0.0.1/*` by default. To use Iris on a self-hosted T3 instance:

- **Edge extension**: add your site origin in the extension’s **Options** page and grant access.
- **Userscript**: add a matching `@match` entry for your site in your userscript manager.

## Updates, recovery and uninstall

- **Updates**
  - **macOS desktop** (`0.9.0+`): click **Update available** in Usage details, or open **Iris Settings → Privacy & maintenance → Iris updates** and choose **Update now**. The daemon fetches the stable release tag, verifies its Git objects and package version, saves the switch only after the open window confirms the new version, and rolls back if activation fails. You can also check from the terminal with `node bin/irisrail.mjs check-update`.
  - **iPhone widgets** ship with the desktop app as a script and sync service. When **Back up and update to v8** appears under **Usage statistics → Phone widget**, use it to enable download retries and local caching. Existing parameters still work.
  - **Edge extension**: replace the contents of the unpacked extension folder, click **Reload** in `edge://extensions` and refresh T3.
  - **Userscript**: update through Tampermonkey or Violentmonkey.
- **Status checks & recovery**
  - Check service, window, pairing and listener status in **Iris Settings → Local connection**, or run `node bin/irisrail.mjs status` in the install directory (healthy output reports `daemon: ready`, `desktop: connected` and `connection: connected`).
  - After a Mac restart or choosing **Later**, open **Iris** via Spotlight (`⌘ Space`) or `~/Applications/IrisRail.app`, or run `node bin/irisrail.mjs resume` in the install directory. Turning Iris off in Settings pauses automatic activation and startup prompts while preserving your preferences.
  - Upgrading older installs: `v1.0.0` can also resume via `~/Library/Application Support/IrisRail/Enable IrisRail.command`. For a first upgrade from `0.8.x`, update the files in the original install directory and reload the login item with `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"`.
- **Uninstall**
  - **macOS desktop**: if you set up widgets, stop sync under **Usage statistics → Phone widget** and check the iCloud summary first. Then run `node bin/irisrail.mjs disable` in the install directory and revoke Iris (formerly IrisRail) in T3’s authorized clients.
  - **Edge extension / Userscript**: remove it from your browser extension or userscript manager and refresh T3.

## Data, permissions and security

Model calls and sign-in are handled by T3 and your chosen provider. Iris collects no telemetry.

**T3 telemetry** is managed in T3 Code. Choose **Off** in **Settings → General → Privacy & telemetry**. If you enabled the old Iris blocker, upgrade T3 Code to 0.1.18 or later first. Iris will set telemetry to Off for the local client and server and restore launch variables that still match its overrides. Other users’ settings stay unchanged. T3 manages custom OpenTelemetry exports separately under Diagnostics.

> **macOS desktop security note**: desktop attachment opens a local debugging port on your Mac. **Other processes running as the same macOS user may also access that port if they can read its port file.** If you prefer not to open a local debugging port, use the Edge extension or userscript instead.

| Scope | What is accessed and where it is stored |
| --- | --- |
| **Optional reports & widgets** | Quota history and names are stored on the Mac. Enabling sync writes the script and a plain-text summary of selected readings to personal iCloud Drive. Only names marked **Show in widget** are included. Chats and sign-in credentials stay out. Script v8 keeps a local copy on the phone for fallback during read failures, valid for one hour after the Mac writes it. Use a Mac where this export is permitted. |
| **Threads & pairing** | Browser installs reuse the open T3 site’s session. Desktop uses the official `t3 pair` flow over loopback and stores its pairing credential in macOS Keychain. UI preferences, ordering and read markers stay on the client. |
| **Collaboration log** | Opening the log reads delegation reports and lead replies. Member messages are read on demand when you view exchanges. Closing the panel releases the log. Iris keeps no separate chat history. |
| **Desktop window attachment** | The daemon verifies that the target is a T3 main window before injecting the runtime. |
| **Quotas & updates** | macOS desktop can query provider services through the local Codex and Antigravity CLIs. Update checks read public GitHub Releases; downloaded updates are stored in `~/Library/Application Support/IrisRail/releases/`. |
| **Browser extension permissions** | The Edge extension requests `scripting`, `storage` and the default hosts above. Self-hosted origins use `optional_host_permissions` and are only granted when you add them. |
| **Privacy & maintenance** | On desktop, inspect external access grants and update Iris. |

## Development and compatibility

All three installs share a [UI runtime](src/runtime/) and [T3 adapters](src/adapters/), while the [macOS service](src/desktop/) and [CLI](bin/irisrail.mjs) handle window attachment, pairing and local quota queries.

Run `npm run check` from the repository root to build all distributions and run basic checks without opening a browser. Add test files relevant to your change with a command such as `npm run check -- test/menu-bar.test.mjs`. Local tests run one file at a time. GitHub Actions runs the full suite, including Microsoft Edge tests, with `npm run check:ci`.

Iris tracks stable T3 releases and orchestration protocol `v2`. When the daily check finds a new release, it verifies the official macOS arm64 archive checksum and exercises thread history, native menus, the right pane, draft model selection, unread markers, usage, Markdown export and background HTML tab file serving in an isolated host with fictional data. Live subscriptions, Keychain, desktop attachment and the system save panel are verified manually. [Verified releases](docs/t3-compatibility.json) · [Compatibility runs](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml) · [Report an issue](https://github.com/dechaosong/IrisRail/issues)
