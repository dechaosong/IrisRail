# IrisRail

[简体中文](README.md) · **English**

IrisRail is an unofficial add-on for T3 Code. Follow delegated tasks and side chats from their parent thread, and see quota, cache hits and output speed beside the model picker. The optional macOS service adds cross-account quota readings and can update IrisRail in an open T3 window.

[**v1.0.0**](https://github.com/dechaosong/IrisRail/releases/tag/v1.0.0) · Tested with stable T3 Code <!-- t3-stable -->`0.1.13`<!-- /t3-stable --> · [Installation](#installation) · [MIT](LICENSE)

## Feature tour

Follow a fictional project called *Tide Atlas* as it puts together a weekend tide guide. These screenshots come from T3 Code 0.1.13 running in isolation with sample threads, accounts and readings. Select any image to see it at full size.

### Find the subtask that needs your approval

The *Weekend tide guide* thread has an approval request. Expand **Subtasks 3** to see that Codex is waiting for you to check the map legend, Antigravity is mapping the shore trail, and the tide table is ready to read. Click a task to open it in T3’s native right pane while keeping the parent thread in view.

| Native T3 Code | With IrisRail and the subtask list open |
| --- | --- |
| <a href="docs/images/guide/en/sidebar-native.png"><img src="docs/images/guide/en/sidebar-native.png" alt="The native sidebar shows an Approval badge on Weekend tide guide" width="320"></a> | <a href="docs/images/guide/en/sidebar.png"><img src="docs/images/guide/en/sidebar.png" alt="The same parent lists Check the map legend as needing approval, Map the shore trail as running, and Compile the tide table as completed and unread" width="320"></a> |

The collapsed row counts pending approvals, running tasks and unread failures when any exist. Expand it to see completed tasks too. Unread results have bold titles, and the status stripe and gradient background have separate switches. The list follows delegation recorded by T3, including subtasks that use the same harness. Helpers created internally by a provider stay within that provider’s thread.

### Ask a side question or branch the conversation

Select a passage in the main timeline and choose **Ask in side chat** to discuss which line to use in the legend. A new assistant reply makes the side chat bold and adds a green dot. Right-click and choose **Add to chat** to place a reference in the parent’s next draft. You choose when to send it.

<a href="docs/images/guide/en/related.png"><img src="docs/images/guide/en/related.png" alt="Related chats lists an unread side chat and the Rainy-day route branch. The side chat menu offers Open in main view, Add to chat and Delete side chat." width="405"></a>

To try a rainy-day route while keeping the original plan, create a chat branch from the thread row. It starts at the latest stable checkpoint. **Open in main view** takes you to the existing branch, and **View source conversation** leads back to its starting point.

### Read usage and output speed beside the model picker

The draft below shows **64%** of the weekly quota remaining, a **79.2%** cache hit rate and **36 tok/s** of output. Click the readings to see that **68.8%** of the context window is in use. The overview also breaks out the **13.6k tokens** and cache hit rate reported by the three related subtasks.

<a href="docs/images/guide/en/composer.png"><img src="docs/images/guide/en/composer.png" alt="The main composer shows weekly quota, cache hits and output speed next to the model and approval controls" width="660"></a>

| Usage details | Throughput |
| --- | --- |
| <a href="docs/images/guide/en/usage.png"><img src="docs/images/guide/en/usage.png" alt="The context window is 68.8% full. Insert /compact is available, and the overview lists the current model and three subtasks separately." width="378"></a> | <a href="docs/images/guide/en/throughput.png"><img src="docs/images/guide/en/throughput.png" alt="The 5-second rate reads 36, the 3-minute average 26 and the session average 29 tokens per second" width="355"></a> |

- The **5-second rate** measures recent output from the main thread. Streaming text provides an estimate, which is calibrated against reported token usage. The composer shows `0 tok/s` when the last five seconds contain no output or the run has stopped.
- The **3-minute average** includes idle time and appears as a dashed line. The **session average** divides total output tokens by total run time across finished main-thread runs with complete usage. Partial coverage shows the number of runs counted. `—` means there are no eligible runs.
- Context usage is available in the details panel by default. You can also turn on the composer’s **context ring**. At the 65% reference line or the model’s reported automatic compaction threshold, **Insert /compact** puts the command in an empty draft for you to send.

<details>
<summary>See the same draft in native T3</summary>

<a href="docs/images/guide/en/composer-native.png"><img src="docs/images/guide/en/composer-native.png" alt="The native composer contains the same draft above the model, supervision, voice and send controls" width="660"></a>

</details>

### Inspect a side chat or subtask in its own pane

Open the side chat about the legend. Its own context reading is **18.8%**, and opening its details shows a **60%** cache hit rate. You can refresh readings or open settings from this pane. Quota belongs to the selected account, so a parent and side chat using the same account see the same remaining allowance.

| Side chat in T3’s right pane | Usage details opened from that pane |
| --- | --- |
| <a href="docs/images/guide/en/side-chat.png"><img src="docs/images/guide/en/side-chat.png" alt="The conversation about the map legend has its own composer and context reading below the messages" width="365"></a> | <a href="docs/images/guide/en/side-usage.png"><img src="docs/images/guide/en/side-usage.png" alt="The side chat shows 18.8% context use, 60% cache hits, and buttons to refresh or open settings" width="330"></a> |

As the pane narrows, context has first priority, followed by quota and cache. **Composer → Side-pane composer** controls this entry. The throughput chart and `/compact` action are available in the main composer.

### Compare accounts and model pools before the next task

On a paired Mac, open **Settings → Subscription quota** from any local thread. The two Codex accounts in this example have **64%** and **41%** of their weekly quota left. Within the Antigravity account, the Gemini pool has **73%** of its five-hour quota left, while the Claude / GPT pool has **18%**.

<a href="docs/images/guide/en/accounts.png"><img src="docs/images/guide/en/accounts.png" alt="The account overview shows five-hour and weekly balances, reset times, the active Codex account, and separate Antigravity pools" width="580"></a>

Reset times are visible by default. Filter by provider, refresh one account or refresh them all. Usage details can also estimate when a quota will run out or how much will remain at reset. Each window gets a 5% observation period first, which is 15 minutes for a five-hour quota and 8 hours 24 minutes for a weekly quota. Browser installations show the readings supplied by the open T3 site.

<details>
<summary>See how native T3 displays the same two Codex accounts</summary>

<a href="docs/images/guide/en/quota-native.png"><img src="docs/images/guide/en/quota-native.png" alt="The native T3 Limits page shows the two Codex accounts in its five-hour and weekly groups" width="650"></a>

</details>

### Discover an update and apply it in the open window

When **Update available** appears in Usage details, click it to open **Privacy & maintenance → IrisRail updates**. The screenshot uses the `0.9.0` window and sample release notes to show the offer to install `1.0.0`. From here you can read the notes, skip that version, or **Check for updates** yourself.

<a href="docs/images/guide/en/update.png"><img src="docs/images/guide/en/update.png" alt="The macOS updater shows v0.9.0 installed, v1.0.0 available, an Update now button and a daily check switch" width="580"></a>

On macOS, **Update now** downloads the release tag, verifies the Git objects and package version, and loads the build into the current T3 window. The service saves the change after that window confirms its version. It restores the previous version if activation fails. The daily check looks for published stable GitHub Releases. An ordinary commit or PR merge alone does not trigger the reminder. Edge and userscript installations show instructions for their respective update paths.

## Installation

### macOS desktop

Install Git, Node.js **22.13 or later** and the T3 desktop app at `/Applications/T3 Code (Beta).app`. Keep the checkout in the location where you intend to use it.

```sh
git clone --branch v1.0.0 --depth 1 https://github.com/dechaosong/IrisRail.git
cd IrisRail
node bin/irisrail.mjs enable
node bin/irisrail.mjs status
```

`enable` starts a user LaunchAgent and pairs via the official `t3 pair` command. On first activation, save your work before accepting any prompt to reopen T3 so the plugin can attach. Once `status` shows `daemon: ready`, `desktop: connected` and `connection: connected`, open a thread to see the usage bar. If you already have the `0.9.0` desktop updater, you can update directly from settings.

On builds with the startup prompt, open T3 as usual. If the window needs to reopen to use IrisRail, a prompt appears once when T3 launches in the foreground. Choose **Later** to keep working for the rest of that launch. When ready, search Spotlight for **IrisRail** or open `~/Applications/IrisRail.app`, then choose **Reopen T3**.

<details>
<summary>First upgrade from a 0.8.x desktop installation</summary>

Update the files in the original installation directory to this stable release. If the LaunchAgent is enabled, reload the plugin service with the command below. Your T3 threads can stay open.

```sh
launchctl kickstart -k "gui/$(id -u)/io.github.dechaosong.irisrail"
```

</details>

### Edge extension and userscript

| Installation | Steps |
| --- | --- |
| **Edge extension** | Download and unzip the [Edge extension](https://github.com/dechaosong/IrisRail/releases/download/v1.0.0/irisrail-edge-v1.0.0.zip). At `edge://extensions`, enable Developer mode, choose **Load unpacked** and select the folder containing `manifest.json`. Refresh T3. If you cloned the repository, you can load [dist/edge-mv3](dist/edge-mv3/) directly. |
| **Userscript** | Download [irisrail.user.js](https://github.com/dechaosong/IrisRail/releases/download/v1.0.0/irisrail.user.js), import it in Tampermonkey or Violentmonkey and refresh T3. The [same script](dist/irisrail.user.js) is included in the repository. |

Browser installs cover `https://app.t3.codes` and HTTP pages on `localhost` and `127.0.0.1` by default. For self-hosted T3, add the site’s origin in the Edge extension options, or add a matching `@match` in your userscript manager. To update Edge, replace the contents of the loaded folder, select **Reload** on the extensions page and refresh T3. Update the userscript through its manager.

## Settings and thread actions

Open the gear in Usage details, or go to **T3 Settings → Appearance → IrisRail**. Language options are Auto, Chinese and English. A fresh installation uses the **Full** preset.

| Preset | What you’ll see |
| --- | --- |
| **Full** | Quota, cache hits and speed next to the model. Sidebar rows have status tints, stripes and shortcuts. Idle rows show the last run duration. |
| **Focus** | Keeps quota, thread status and related chats. Hides speed, cache hits and row shortcuts, and turns off drag reordering and extra context menu actions. |
| **Power saver** | Hides enhancements and pauses live sampling. Settings remain accessible. |

- **Composer** controls the main usage bar, the subtask preview above it (off by default), and side-pane usage (on by default). **Sidebar → Subtasks and related chats** has independent switches for the list, task stripes, gradient backgrounds and unread side-chat dots.
- **Row shortcuts** start with Archive, Mark unread and Create chat branch, in that order. Choose up to three. Overflow goes into `⋯` as the sidebar narrows. In **Sidebar**, reorder actions, add **Export Markdown** or configure context menu additions. Export uses full history when available and labels exports limited to visible messages.
- **Thread organization** includes drag reordering. A paired desktop can reorder pinned and active threads. Project folder order is saved on the current client. Desktop archive has an eight-second undo. Device names are visible by default, and background alerts start off.
- **Local connection** shows service, window, pairing and listener status. Choose **Turn off IrisRail** to pause the plugin and its startup prompt while keeping your preferences. Resume from T3’s Appearance settings or search Spotlight for **IrisRail**. On `v1.0.0`, open `~/Library/Application Support/IrisRail/Enable IrisRail.command` or run `node bin/irisrail.mjs resume`.

## Privacy and data

IrisRail has no telemetry of its own. T3 and the selected provider handle conversations, sign-in and model calls. The features you use determine where data flows.

| Feature | Destination and control |
| --- | --- |
| Conversations, usage and read state | Browser installs use the signed-in session on the open T3 origin. The desktop service talks to local T3 over loopback and stores its pairing credential in macOS Keychain. Preferences, ordering and read markers are stored on the client. |
| Account quotas | The macOS service can query provider services through local Codex and Antigravity CLIs. API-key instances, proxies and custom endpoints appear as custom gateways. An optional HTTP source can fill in missing windows by account instance when configured. |
| Updates | Daily checks can be turned off. A check reads public GitHub Release metadata. Applying an update downloads the desktop release into `~/Library/Application Support/IrisRail/releases/`. |
| Host privacy and cleanup | On desktop, inspect authorized clients, manage model tool update checks and block T3’s telemetry domains in attached windows. Cleanup backs up SQLite before removing soft-deleted conversation details and keeps the two most recent backups. |

Desktop integration opens a local debugging port for T3. Other processes running as the same macOS user that can read the port file can also access that port. The service loads IrisRail into verified T3 main windows. [Desktop integration](src/desktop/) · [Host privacy controls](src/desktop/host-privacy.mjs)

## Compatibility, development and removal

IrisRail tracks stable T3 Code releases and orchestration protocol `v2`. Daily compatibility checks verify the official macOS arm64 archive checksum, run the suite, and exercise thread history, the right pane, usage and Markdown export against a released T3 build in isolation. The version at the top comes from the verified record merged into this repository. Live subscriptions, Keychain, desktop injection and the system save dialog have separate manual checks. [Verified releases](docs/t3-compatibility.json) · [Compatibility runs](https://github.com/dechaosong/IrisRail/actions/workflows/t3-stable.yml)

All three targets share the [UI runtime](src/runtime/) and [T3 adapters](src/adapters/). The [build script](scripts/build.mjs) writes `dist/` using Node.js with zero third-party npm dependencies. Include the matching distribution files when changing the runtime. The browser suite uses Microsoft Edge.

```sh
npm run check
node --test .github/compat/compatibility.test.mjs
```

To **uninstall** on macOS, turn off telemetry blocking first if you enabled it, so the original values are restored. Run `node bin/irisrail.mjs disable` and revoke IrisRail in T3’s authorized clients. For Edge or a userscript, remove it in its manager and refresh T3. See the [CLI](bin/irisrail.mjs) for the other commands.

Source code is licensed under [MIT](LICENSE). T3 Code and the provider names and marks belong to their respective owners and identify the host and execution providers in the interface.
