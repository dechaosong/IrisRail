# IrisRail usage on iPhone

[简体中文](SCRIPTABLE.md) · [IrisRail 3.1 for macOS](../../README_EN.md#macos-desktop) · iPhone widget beta

All new reports and exports start off. To check the same subscription limit on two Macs, sign in to the same account and workspace on each Mac, grant usage access in T3, then enable **Accounts** on each. Each Mac reads the provider independently. You can leave widget sync off.

## Install or upgrade

Follow the [macOS desktop instructions](../../README_EN.md#macos-desktop) to install and pair IrisRail. If you already use IrisRail, upgrade to 3.1 or later under **IrisRail Settings → Privacy & maintenance → IrisRail updates**. The desktop version includes both the sync service and the phone script. When **Back up and update to v8** appears under **Phone widget**, use it to keep your selections and widget parameters while updating the script.

## Mac reports

Open **IrisRail Settings → Usage statistics**. **T3 sessions** opens first. For balances alone, enable **Accounts**. Use the gear for additional reports. Upgrades keep existing choices. Browser installs retain session statistics.

![The four optional reports, off by default](../images/features/en/usage-options.png)

- **Accounts** shows five-hour and weekly quota windows from T3, reset times and editable names. Turning it off also turns off quota history and Codex daily reports.
- **Record quota history** samples existing T3 readings at most once per account every five minutes. After two readings, select **History** for the last 24 hours or seven days. Disabling recording preserves previous samples locally. Charts are never exported.
- **Codex daily reports** is off by default. Enable it and expand the row in Accounts to read 7, 30 or 90 days for the selected login. Successes are cached for one hour, transient failures for five minutes. AGY shows quota only.
- **Tokens and models on this Mac** reads authorized logs when you expand the row in Accounts. Results are cached per filter for five minutes and stay visible during refresh on the same day. Use **Advanced options** to include disabled instances or compare Magpie and Kaboo records.

The Mac views and widget exports are separate choices. To end a previously configured export, stop sync in the widget panel.

## Set up on one personal Mac

1. Install and open [Scriptable](https://scriptable.app/) on iPhone. Use the same Apple Account and iCloud Drive on both devices. Under [Settings → your name → iCloud](https://support.apple.com/guide/iphone/iphbbcf8827d/ios), enable **Drive → Sync this iPhone** and **Saved to iCloud → See All → Scriptable**. If its folder is missing, save a script on iPhone and wait for the folder to appear on the Mac.
2. Use an IrisRail desktop build with widget support. Keep T3 running and paired on the Mac. Sign in to the desired providers and allow usage access in T3. Duplicate logins for the same account and workspace appear as one eligible account.
3. Open **Usage statistics → Phone widget**. Switch preview sizes to try sample data. Select up to four accounts for quotas. Choose **Codex daily reports** only if you want their official token reports.
4. Optionally select providers under **Tokens and models on this Mac**. This reads local logs and may include other logins. **Sync about every 5 minutes** is optional. With it off, only saving or **Sync now** publishes data.
5. Click **Choose Scriptable folder** and select Scriptable’s own folder in your personal iCloud Drive. Review your selection and click **Enable and sync**. Allow access to the folder if macOS asks.

![Sample accounts and widget setup](../images/features/en/widget-setup.png)

Use only one Mac where exporting to personal iCloud is permitted. Avoid shared folders, project directories and the iCloud root. Anyone with folder access can read the plain-text summary. IrisRail installs `IrisRail.js` and writes only the chosen readings and optional shared aliases to `IrisRail-usage.json`. Chats, credentials, emails from provider profiles, local instance names, login hashes, file paths and request IDs stay out. Neither signing nor T3 Connect is required.

## Add the widget

Wait for both files to appear under **Files → iCloud Drive → Scriptable** on iPhone. Run IrisRail in Scriptable once. Add a Scriptable widget to the Home Screen, edit it and select **IrisRail**. Choose **Run Script** for **When Interacting**. Each widget has its own **Parameter**.

**Try two medium widgets.** With Codex and AGY synced, leave the first Parameter blank for weekly Codex and Gemini limits and reset times side by side. Set the second to `usage` for today's tokens and a seven-day trend on the left and model totals and shares on the right. Enable local tokens in the widget sync settings first.

In **Phone widget → Widget preview** on Mac, choose accounts, pools and periods, then copy the parameter to the iPhone widget. Items appear in selection order. Deselect and reselect to change it. The preview uses sample numbers without enabling sync. Parameters filter the exported summary without expanding access. For an older script, choose **Back up and update** on the exporting Mac and wait for iCloud. Existing parameters still work. Clear Parameter to restore the default.

| Size or parameter | Display |
| --- | --- |
| Medium, blank | Equivalent to `week codex gemini` with both providers synced. A single provider keeps the overview. The footer shows the Mac total or an available Codex report. |
| `all` | The previous overview, with five-hour limits first. Medium and large show up to four pools. |
| `week codex gemini` | Weekly limits for Codex and AGY’s Gemini pool. Missing periods show a dash. Use `5h` instead for five-hour limits. |
| `week codex:2 gemini:1` | The second Codex and the first AGY Gemini pool. Omit numbers to match all exported logins of a type. Use `claude` for Claude/GPT or `agy` for both pools. Small displays up to two explicit choices and can show a secondary window for one choice. Medium and large show up to four. |
| `codex:2` or `agy:1` | One login, including both AGY pools when available. |
| `account` or `account codex:2` | The first or specified Codex daily report, ending on its latest reported date. A dash means missing data. Zero means the provider reported zero. |
| `usage` or `usage agents` | Today’s local tokens and shares by model or provider, plus a seven-day total and trend in the Mac time zone. Shares use the full local daily total. Medium shows the top two. Large shows up to six. |
| Large, blank | Quotas plus local usage and up to four models, or an available Codex report. |
| `demo`, `demo usage`, `demo account` | Fictional samples. Remove `demo` for actual readings. |

Existing widgets with `rows` or `cards` keep those layouts. Remove that word to use the default style.

![Widget status and parameter examples](../images/features/en/widget-ready.png)

Local totals and provider daily reports may overlap. Do not add them. A Mac can see balances affected by other devices but can only count local model records it can read.

## Names, refresh and upgrades

- For **Download pending** or **Waiting for Mac** on older scripts, find `IrisRail-usage.json` in **Files → iCloud Drive → Scriptable** on iPhone. Tap the cloud icon or hold the file and choose [Keep Downloaded](https://support.apple.com/guide/iphone/iphe9aff429a/ios). Run IrisRail in Scriptable again. For a missing file or unavailable iCloud, check the two switches above and the folder on the Mac. For an invalid summary, click **Sync now** on the Mac and compare file times.
- **Cached** in v8 means iCloud was temporarily unreadable. The time shown is the original reading time. Scriptable keeps one local copy of the selected summary. The script waits up to three seconds for a download and can reuse a copy for up to an hour from the Mac write time. A new summary replaces the entire selection. If one login loses access, the script drops its alias and readings while keeping the other authorized data. A stop, full revocation or invalid summary clears the cache. Expired copies are discarded on the next run. A device that is offline cannot receive revocations immediately.
- Click the name or pencil in **Accounts**. Each Codex login has its own name. Both AGY pools share a name. Press Enter to save, Esc to cancel or **Reset** to restore default numbering. Names up to 16 characters persist on each Mac separately. In **Show in widget**, opt in on the exporting Mac for that name to accompany a selected account. Changing a name does not change widget parameters. Avoid personal information, email addresses and paths.
- The existing IrisRail service handles automatic writes while the Mac is awake, signed in and paired with a running T3. No extra login item, terminal or open statistics page is needed. **Last write** confirms the Mac wrote a file. Check file times on both devices and the Scriptable preview if iPhone is behind.
- The script normally requests a refresh after 15 minutes. On a read failure v8 requests a retry after five minutes. An earlier quota reset, midnight or cache or report expiry takes priority. [iOS controls the actual timing](https://scriptable.app/docs/reference/listwidget/). The widget marks stale quota or local data after 30 minutes. Daily reports may lag, are marked stale after an hour and hidden after 24 hours. The phone cannot wake your Mac.
- Desktop updates include the sync service. Check the script version under **Phone widget**. **Back up and update** saves the recognized previous script as a `.bak` file. Rename locally edited scripts yourself before installing. Routine sync only updates the summary.
- Migrating from the separate preview login item requires reviewing **Edit settings** and saving again after updating the script. Select automatic sync again if desired. Keep the old install folder until migration finishes.
- Before switching Macs or folders or uninstalling, use **Stop sync → Confirm stop** on the original Mac. This clears the binding and replaces published readings with an empty state. The script and desktop reports remain. If the directory is inaccessible, check iCloud and remove the old summary manually. Pausing IrisRail only pauses its timer. Revoking provider access takes effect on the next successful sync.

## Optional CLI

From the updated install directory, use Node.js 22.13 or later, preferably 24. Missing Zstandard support limits compressed log coverage. The CLI and settings panel share one configuration. Use the current account numbers from `list`. A new setup replaces all selections.

```sh
node scripts/scriptable.mjs list
node scripts/scriptable.mjs setup --accounts codex:1,codex:2,antigravity:1 --account-usage --auto
node scripts/scriptable.mjs status
```

Omit `--account-usage` and `--auto` for manual quota only. Add `--usage codex,antigravity` for local totals. Use `--include-disabled` and `--compare` only when needed. Use `--folder` for an existing folder instead of the picker. Run `sync` to write once, `upgrade` to update the script, or `stop` to end the export.
