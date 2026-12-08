# IrisRail user guide

[Overview and installation](../../README_EN.md) · [简体中文](zh-CN.md)

This guide covers IrisRail v2.0.0 on T3 Code `0.1.15`. The dark session analysis and usage statistics screenshots come from an isolated copy of that host with fictional Atlas survey data. The Tide Atlas examples use sample conversations and accounts from T3 `0.1.13`, with the external browser setting shown in `0.1.14`. Select an image to see it at full size.

## Session analysis

Click the usage reading beside the model picker, then **View session analysis**. The main composer opens the current conversation’s analysis. The same entry in a side chat or subtask opens that thread’s readings.

1. In **Overview**, select a point on the context chart. In the example, the third model turn used 3.2k tokens of the context window, up 1.6k from the previous comparable turn. Session totals below the chart add up input and output across turns.
2. Choose **View turn usage and tools** to inspect that turn’s input, cache reads and output. The input breakdown identifies its source. Categories inferred from visible text are estimates. Tool output sizes are measured in bytes. Open a command’s recorded output to inspect the text.
3. In **Cache & compaction**, compare cache readings across turns and inspect recorded compactions. If the panel shows a recent snapshot with earlier turns missing, choose **Load full history** to include the older records T3 can return.

<a href="../images/guide/en/session-analysis.png"><img src="../images/guide/en/session-analysis.png" width="500" alt="Context usage for turn 3 rose by 1.6k tokens to 3.2k."></a>

## Usage statistics

Choose **All session usage** in Usage details, or open **IrisRail Settings → Usage statistics**. This view covers unarchived sessions in the current T3 environment, including subtasks. **Coverage** shows how many model turns have complete receipts and how many report cache reads. The weighted cache hit rate divides cached input by total input for the turns that report both.

Select a project or model to narrow the totals. In the example, the Atlas project used 8.1k input tokens across three days. Select December 1 in the chart, then open *Coastal survey and specimen register*. The detail opens on the model turn with the largest comparable context increase that day. If no positive increase can be compared, the panel can select a turn with recorded input instead. Use the back arrow to return to the same date and filters. For older turns, switch **Recent snapshots** to **Full history**.

<a href="../images/guide/en/usage-statistics.png"><img src="../images/guide/en/usage-statistics.png" width="560" alt="Daily input for the Atlas project and the sessions that contributed to it."></a>

## Subtasks

T3 already puts an approval badge on the parent thread. IrisRail adds a list underneath it. Expand **Subtasks 3** to see the map legend waiting for approval, the shore trail in progress and the tide table ready to read. Click any entry to open its native right pane while the parent stays in view.

| Native T3 | With IrisRail |
| --- | --- |
| [![The native sidebar marks Weekend tide guide as needing approval](../images/guide/en/sidebar-native.png)](../images/guide/en/sidebar-native.png) | [![The same thread lists three subtasks with provider icons and individual states](../images/guide/en/sidebar.png)](../images/guide/en/sidebar.png) |

The parent and its indented subtasks use a subtle status tint and stripe. The collapsed row shows nonzero counts for pending approvals, running tasks and unread failures. Expand it to see unread results in bold. This list follows the delegations T3 records, including those that use the same harness as the parent. A provider’s internal helpers stay in its own execution history.

## Side chats and branches

Select text in an assistant reply and choose T3 0.1.15’s native **Ask in side chat**. T3 opens a right-pane chat with a citation back to the reply. For reasoning or tool output, IrisRail supplies the selection action and puts the text in the side-chat draft. Select another passage this way while that side chat is active to append it to the same draft. When there is an unread reply, the entry turns bold and shows a green dot. Choose **Add to chat** to place a reference in the parent’s draft.

<a href="../images/guide/en/related.png"><img src="../images/guide/en/related.png" alt="Related chats lists a side chat and a rainy-day branch, with the side chat’s context menu open" width="410"></a>

For a different route, choose **Create chat branch** on the thread row to start at its latest stable checkpoint. **Open in main view** opens the existing branch. **View source conversation** takes you back to its origin. Deleting a side chat follows your T3 confirmation setting.

## Usage and speed

In the main composer, **Week 64%** is the account’s remaining weekly allowance, **Cache 79.2%** is the share of this conversation’s input tokens served from cache, and **36 tok/s** is output over the last five seconds. Click the readings to see context usage, totals for the current model and a separate total for related subtasks.

<a href="../images/guide/en/composer.png"><img src="../images/guide/en/composer.png" alt="The main composer shows weekly quota, cache hits and output speed beside the model picker" width="680"></a>

<details>
<summary>Compare the same composer in native T3</summary>

<a href="../images/guide/en/composer-native.png"><img src="../images/guide/en/composer-native.png" alt="Native T3 shows the same draft above the model, approval and send controls" width="680"></a>

</details>

| Usage details | Throughput |
| --- | --- |
| [![Usage details breaks out context, the current model and related subtasks](../images/guide/en/usage.png)](../images/guide/en/usage.png) | [![The chart shows the five-second rate, three-minute average and session average](../images/guide/en/throughput.png)](../images/guide/en/throughput.png) |

- The **five-second rate** estimates output as the main reply streams and is calibrated when token usage arrives. It returns to zero when the run ends or when five seconds pass without output.
- The **three-minute average** includes idle time. The **session average** divides output tokens by total run time across finished main-thread runs with complete receipts. Partial data shows how many runs were counted. A dash means there are no eligible runs.
- **Context usage** is available in the details panel. Turn on the context ring to see it in the composer. At the 65% reference line or the model’s reported auto-compaction threshold, **Insert /compact** puts the command in an empty draft for you to send.

### Inspect a single reply

Per-reply usage is off by default. In **IrisRail Settings → Composer → Below replies**, enable **Show token usage per reply** to display a finished reply’s main-model input and output token total to the left of its timestamp. Click the count to see input, the portion served from cache, output and run time. Counts use k for thousands and M for millions. Run time uses seconds (s), minutes (min) or hours (h). Hover over a reading for its exact value. With partial receipts, click **Usage incomplete** to inspect the available readings.


<a href="../images/guide/en/reply-usage.png"><img src="../images/guide/en/reply-usage.png" alt="The token count next to the timestamp opens usage for this reply" width="320"></a>

### Whose usage is in the right pane?

A side chat or subtask has its own context and cache readings. Quota follows the selected account, so a parent and side chat can both show **Week 64%** while using different amounts of context. As the pane narrows, it prioritizes context, then quota, then cache. Output speed is available in the main composer.

| A side chat | Its usage details |
| --- | --- |
| [![The side chat about the map legend shows account quota and its own context in the right pane](../images/guide/en/side-chat.png)](../images/guide/en/side-chat.png) | [![Side-chat details show 18.8% of context used and a 60% cache hit rate](../images/guide/en/side-usage.png)](../images/guide/en/side-usage.png) |

## Account quotas

On a paired Mac, open **IrisRail Settings → Subscription quota** from any local thread. Compare five-hour and weekly balances across Codex accounts or inspect separate Antigravity model pools. Reset times are visible by default. Filter by provider and refresh a single account or the whole list.

Under an Antigravity account, expand **Activate quota windows after reset**. Gemini and Claude / GPT each have their own **7 days** and **5 hours** switches for supported windows. All switches start off. When an enabled window comes due, IrisRail can send a short task using that pool’s quota. Each activation task stays in the T3 sidebar where you can read, archive or delete it. If two windows in the same pool come due together, one task covers the attempt. **Task sent** records submission. The card shows a new deadline only after the provider reports one.

<a href="../images/guide/en/accounts.png"><img src="../images/guide/en/accounts.png" alt="Two Codex accounts and separate Antigravity model pools show remaining quota and reset times" width="650"></a>

<details>
<summary>Compare the Codex Limits page in native T3</summary>

<a href="../images/guide/en/quota-native.png"><img src="../images/guide/en/quota-native.png" alt="Native T3 groups the two Codex accounts into five-hour and weekly limits" width="650"></a>

</details>

**Available credits** appears when T3 or the provider supplies a balance for the account. For Codex, an explicitly reported zero balance displays as `0`. The row is hidden when the balance is unavailable. Pool percentages and reset-card counts have their own rows.

**Codex rate limit reset cards.** Usage details shows the reading’s update time next to the plan name and the current account’s card count above available credits, including zero. With **Show reset times** on, the account overview lists each known expiry in local time, soonest first, with its date, hour, minute and time zone. Turn it off to hide both window countdowns and card expiry details. Known card counts and credit balances stay visible. A card explicitly reported as having no expiry reads “No expiry.” If the provider supplies only a count or a partial list, the account shows how many cards have unknown dates. The browser can use T3’s count and earliest expiry. A paired Mac can ask Codex for individual dates.

<a href="../images/guide/en/reset-cards.png"><img src="../images/guide/en/reset-cards.png" alt="The reset-card count appears above available credits" width="380"></a>


Usage details estimates when a quota will run out or how much will remain at reset. Each window has its own observation period of 5%, or 15 minutes for a five-hour window and 8 hours 24 minutes for a weekly one. API-key instances, proxies and custom endpoints appear as **Custom gateway**. An optional HTTP source can supply missing quota windows by account instance once configured.

Some T3 instances require permission to read usage. If the account card or Usage details shows a permission hint, open **T3 Settings → Providers**, find that instance and turn on **Usage access**. Antigravity shows separate readings for the Gemini and Claude / GPT pools.

## Settings and thread actions

Open **T3 Settings → Appearance → IrisRail** or use the gear in Usage details. Language options are Auto, Chinese and English.

| Preset | What it does |
| --- | --- |
| Full (default) | Shows row shortcuts, status stripes and tints, last run duration, and quota, cache and speed beside the model. |
| Focus | Keeps quota, thread status and related chats. Hides cache, speed and row shortcuts, and turns off drag reordering and extra context menu actions. |
| Power saver | Hides the enhancements and pauses live sampling. Settings remain accessible. |

- In **Sidebar**, adjust row tints, the left status stripe, unread side-chat dots and device names independently. Row shortcuts start with Archive, Mark unread and Create chat branch. Choose up to three and reorder them. As space narrows, extra actions move to `⋯`. **Export Markdown** uses full thread history when available. If only visible messages can be exported, the file says so.
- Under **Sidebar → Conversation rows**, enable the status tint or stripe to reveal its strength slider. Under **Subtasks and related chats**, adjust the subtask tint and stripe separately. Each slider ranges from 25% to 175%, with 100% as the default. Optionally apply the subtask colors to side chats and branches to show their own states.
- **Highlight project headers** is off by default. Turn it on for warm gray headers and semibold project names. Choose a preset or custom color and adjust its strength. Collapsed headers use a lighter tint and retain the project’s T3 icon.
- Under **Row actions and context menu**, choose the shortcuts for the row and its `⋯` menu. On T3 0.1.15, the menu uses the host’s own presentation and applies to the row you opened it from. Enable **Append IrisRail actions** to add plugin actions to the right-click menu.
- **Thread organization** includes drag reordering. Paired desktops can reorder pinned and active threads. Project folder order stays on the current client. Desktop archiving gives you eight seconds to undo. Background alerts are off by default. When enabled, IrisRail keeps successful scheduled runs quiet and still alerts you to approvals, questions and failures.
- **Composer** controls the subtask preview above the main input (off by default) and usage in the right pane (on by default).

## Turn details

Open **IrisRail Settings → Composer → Turn details**. Both options are off by default. You can enable each one independently. Switching presets preserves your choices.

- **Allow collapsing failed or stopped turns** adds a disclosure below the prompt. Click it to collapse tool calls, progress messages, recovered retries, completed subagents and text updates that other agents sent mid-turn. Click again to restore the original rows. Your messages, the prompt that started each turn, final replies, final errors and pending requests stay visible.
- **Automatically load earlier turns** uses T3’s history pages to fill in older prompts and replies when you open a chat or enable this option. You can keep reading in place and expand individual turns as needed. Turning the option off stops further loading and keeps the history already on screen.

## Open HTML files and links in your default browser

On macOS, right-click an HTTP(S) link in a message to use T3’s native **Open in system browser** action. IrisRail adds the same action to `.html` and `.htm` files in messages and to web and HTML file tabs in the right pane. When you right-click a background tab, the current tab stays selected. Web pages open at the tab’s most recent URL. Files on the paired Mac open at their original location so relative images, scripts and styles can load. Files in a remote environment open at the temporary URL provided by that environment.

The extra entries are enabled by default under **IrisRail Settings → Composer → HTML files and browser tabs**. Web links in messages always use T3’s own menu.

<a href="../images/guide/en/external-browser.png"><img src="../images/guide/en/external-browser.png" alt="Open in external browser enabled in the Message links and browser tabs section" width="620"></a>

## Browser and self-hosted sites

For a self-hosted T3, add its origin in the Edge extension options, or add a matching `@match` in your userscript manager. A clone includes the [unpacked Edge directory](../../dist/edge-mv3/) and the [userscript](../../dist/irisrail.user.js). To update Edge, replace the contents of the loaded folder, choose **Reload** in `edge://extensions` and refresh T3. Update a userscript through its original manager.

## Updates, recovery and removal

In an attached macOS window, click **Update available** in Usage details, or open **IrisRail Settings → Privacy & maintenance → IrisRail updates**. Read the release notes, check manually, skip a version or turn off daily checks. The screenshot uses a fictional `v1.2.1` update notice to demonstrate the controls.

<a href="../images/guide/en/update.png"><img src="../images/guide/en/update.png" alt="The sample update notice shows release notes, Update now and the daily check switch" width="620"></a>

Desktop versions from `0.9.0` support **Update now**. The service fetches the stable tag, verifies its Git objects and package version, and saves the change once the open window confirms the new version. It rolls back if activation fails. **Local connection** shows the service, window, pairing and listener states. Run `node bin/irisrail.mjs status` in the installation directory to check for `daemon: ready`, `desktop: connected` and `connection: connected`.

- **After a Mac restart**, open T3 as usual. If prompted, save your work and choose **Reopen T3**, or choose **Later** to keep working. To resume later, search Spotlight for **IrisRail** or open `~/Applications/IrisRail.app`. Turning the plugin off in settings pauses startup prompts and preserves your preferences.
- **On an older version**, `v1.0.0` can resume from `~/Library/Application Support/IrisRail/Enable IrisRail.command` or with `node bin/irisrail.mjs resume` in the installation directory. For a first upgrade from `0.8.x`, update the files in the original installation directory, then reload the enabled login item with `launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"`.
- **To uninstall** on macOS, turn off T3 telemetry blocking first if you enabled it, so the original values are restored. Run `node bin/irisrail.mjs disable` in the installation directory and revoke IrisRail in T3’s authorized clients. Remove the Edge extension or userscript in its manager and refresh T3.

## Data and permissions

| Feature | What it accesses |
| --- | --- |
| Threads and pairing | Browser installs reuse the open T3 site’s session. The desktop service uses the official `t3 pair` flow, connects over loopback and keeps the credential in macOS Keychain. Interface preferences, ordering and read markers stay on the client. |
| Desktop windows | The service checks that its target is a T3 main window. Other processes running as the same macOS user can access the debugging port if they can read its port file. |
| Quota and updates | The macOS integration can query provider services through the local Codex and Antigravity CLIs. Update checks read public GitHub Releases. Applying an update downloads it to `~/Library/Application Support/IrisRail/releases/`. |
| Privacy and cleanup | On desktop, inspect authorized clients, manage model tool update checks and optionally block T3 telemetry domains in attached windows. Cleanup backs up SQLite before clearing details from deleted threads that have stopped running. It retains the two latest backups. |

Stable-release CI uses an isolated T3 host and fictional data. Live subscriptions, Keychain, desktop attachment and the system save panel have separate manual checks. [Compatibility record](../t3-compatibility.json) · [Desktop implementation](../../src/desktop/) · [CLI](../../bin/irisrail.mjs)
