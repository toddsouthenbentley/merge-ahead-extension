<img src="src/icons/icon.svg" alt="Merge Ahead icon: a yellow merge road sign" width="96" />

# Merge Ahead

A Chrome extension listing open pull requests that need you, in the repositories you choose:

- **Review requested**: your review is requested. Sorted by when each PR was marked ready for review, oldest first. PRs that were never drafts use their creation time.
- **Awaiting my reply**: unresolved review threads you commented on where, since your last comment, the PR's author has replied or someone has @-mentioned you. Replies from anyone else don't count, so those PRs stay in **Participating**. There's one link per thread.
- **Participating**: other people's open PRs that you've commented on, been mentioned in or been assigned to, and that aren't in the sections above, most recently updated first.
- **My open PRs**: your own open, non-draft PRs, most recently updated first.

Under each PR, a line shows:

- your own latest review, on PRs you've reviewed: **✓ approved** in green, with **new commits** in amber after it if commits were pushed since (your approval still counts unless the repo dismisses it, which shows as approval pending), **changes requested**, or **approval pending**, in bold purple (you only commented, or your approval was dismissed)
- whether its checks are passing (✓), failing (✗) or running (●), if it has any
- how many files it changes, and the lines added and removed (a zero count is left out)
- how many other people approved it or requested changes, counting each reviewer's latest review. "Other" means your own review isn't counted, and it's left out on your own PRs
- how many review threads are unresolved, out of all of them, if any are
- whether it has merge conflicts

Parts with nothing to show, such as no reviews or no unresolved threads, are left out. Hover over a part to see what it means.

The toolbar badge shows how many PRs are in the first two sections. It refreshes every 5 minutes, and you can refresh manually with ↻. Refreshes pause while you're away (no keyboard or mouse input for 5 minutes, or the screen is locked), and catch up when you're back. Opening the popup or side panel also refreshes if the data is more than a minute old.

Clicking a PR switches to a tab already open on that PR (any page of it), or opens a new tab. Thread links move the existing PR tab to the comment. ⌘-click and middle-click keep the browser's normal behaviour.

New tabs opened this way go into a tab group named after the PR's section (a PR that's both review-requested and awaiting your reply goes in **Awaiting my reply**). New groups start collapsed, and opening or switching to a PR from the extension keeps a collapsed group collapsed. If you change a group's colour in Chrome, it's remembered for that section the next time its group is created. Tabs already open on a PR aren't added to a group. After each refresh, a tab in one of these groups whose PR has moved to a different section (for example, a review request that now has a comment awaiting your reply) moves to that section's group, even if it's the tab you're on. A tab the extension opened is closed if its PR is no longer on the dashboard (merged, closed, or no longer needing you). It's only closed if it's still on that PR and still in one of these groups. Tabs you've navigated elsewhere, moved out of the groups, or are currently looking at are left alone. The extension forgets which tabs it opened when Chrome quits, so tabs restored after a restart aren't closed automatically.

**⇥** in the popup moves the dashboard to the side panel, and from then on the toolbar button opens the side panel directly (and closes it again). This is remembered across restarts and extension updates. Chrome closes the side panel when the extension is updated or reloaded, and only lets it reopen on a click, so click the toolbar button to bring it back. **⇤** in the side panel switches back to the popup.

**A−** / **A+** change the text size (11–28px, default 16px), and **A** resets it to the default. The setting is saved and shared by the popup and side panel.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and select the `src` folder.
3. Pin the extension so its badge is visible.

After editing files, click the reload icon on the extension's card.

## Token

The token is held in `chrome.storage.session`: in memory only, never written to disk, and cleared when Chrome quits. Paste it again after each restart, or install the gh helper below so the extension gets it itself. If GitHub rejects the token, the extension forgets it and asks again. To remove it yourself, use **Forget token** in the settings.

To use your `gh` token:

```bash
gh auth token | pbcopy
# paste it into the extension, then clear the clipboard:
pbcopy < /dev/null
```

Any token that can read pull requests in the repos you choose works, for example a fine-grained token with read-only **Pull requests** access. A fine-grained token may also need read access to **Commit statuses** for the checks; this hasn't been tested. A fine-grained token only sees the organisations and repos it was granted, which also limits what the settings page can find.

### gh helper (optional)

A small helper lets the extension run `gh auth token` itself, so you never paste the token and it never goes through the clipboard. It uses Chrome [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), which lets only this extension run it. Install it once from the repo folder:

```bash
# macOS and Linux
native-host/install.sh
```

```powershell
# Windows, in PowerShell (not Git Bash)
powershell -ExecutionPolicy Bypass -File native-host\install.ps1
```

It writes a helper that runs `gh`, and registers it with Chrome:

- macOS: `~/Library/Application Support/Merge Ahead/gh-token`, registered by `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/merge_ahead.gh_token.json`
- Linux (untested): `~/.local/share/merge-ahead/gh-token`, registered by `~/.config/google-chrome/NativeMessagingHosts/merge_ahead.gh_token.json`
- Windows (untested): `%LOCALAPPDATA%\Merge Ahead\gh-token.bat` and `merge_ahead.gh_token.json` next to it, registered by the registry key `HKCU\Software\Google\Chrome\NativeMessagingHosts\merge_ahead.gh_token`. The `.bat` runs PowerShell with the code passed inline, so an execution policy that blocks scripts doesn't block it.

The installer works out the extension's ID from the path of `src/`, which is how Chrome assigns IDs to unpacked extensions. Check that the ID it prints matches the one on the extension's card in `chrome://extensions`. If it doesn't, pass the right ID: `native-host/install.sh <extension-id>`, or `install.ps1 <extension-id>` on Windows. Run it again after moving the repo, or after moving or reinstalling `gh`. To remove it, run `native-host/install.sh --uninstall`, or `install.ps1 -Uninstall`.

With the helper installed, the extension asks it for a token whenever it has none: when Chrome starts, and after a pasted token is rejected. The token is still only held in memory. If GitHub rejects the helper's token, or you click **Forget token**, the extension stops asking the helper until you enter a token or restart Chrome. Without the helper, nothing changes.

## Settings

Open the settings with **⚙** in the popup or side panel, or with **Options** in the extension's menu.

- **Repositories**: the dashboard only shows PRs from the repositories and accounts you pick. With none picked, it shows PRs from every repository. You can add repos by:
  - choosing from suggestions based on the PRs you've been involved in over the last six months;
  - searching by name, or by `owner/name` for repos outside your organisations;
  - browsing your account or one of your organisations. Here you can also add all of its repos at once, including ones created later.
- **Hide PRs from bots**: hides PRs opened by Dependabot and GitHub Actions. Both are ticked by default.
- **GitHub token**: shows which account the token belongs to, with a **Forget token** button. A new token is entered in the popup or side panel.

Changes are saved straight away and the dashboard refreshes. Tabs for PRs that drop off the dashboard as a result are closed like any other stale tab.

Settings are kept in `chrome.storage.sync`, so they survive extension updates and reloads, and follow your Chrome profile to other computers if Chrome sync is on. Uninstalling the extension deletes them.

The refresh interval and the list of bots are in [`src/config.js`](src/config.js).

## Type checking

```bash
pnpm install
pnpm check
```

See [AGENTS.md](AGENTS.md) for design notes, gotchas and how to test the extension.
