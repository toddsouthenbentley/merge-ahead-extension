<img src="src/icons/icon.svg" alt="Merge Ahead icon: a yellow merge road sign" width="96" />

# Merge Ahead

A Chrome extension that lists the open pull requests waiting on you, in the repositories you choose.

## Sections

- **Review requested**: your review is requested. Oldest first, by when the PR was marked ready for review.
- **Awaiting my reply**: unresolved review threads you commented on where, since your last comment, the PR's author has replied or someone has @-mentioned you. There's one link per thread.
- **Participating**: other people's PRs you've commented on, been mentioned in or been assigned to, and that aren't in the sections above.
- **My open PRs**: your own open, non-draft PRs.

The last two are sorted by most recently updated. The toolbar badge counts the PRs in the first two.

## PR details

A line under each PR sums up its state. Parts with nothing to show are left out, and hovering over a part explains it.

| Part | Meaning |
| --- | --- |
| `you: ✓ approved` | You approved. `new commits` after it means commits were pushed since. Your approval still counts unless the repo dismisses it. |
| `you: changes requested` | Your latest review requests changes. |
| `you: approval pending` | You reviewed or commented without approving, or your approval was dismissed. |
| `✓ checks`, `✗ checks`, `● checks` | Checks are passing, failing or running. |
| `3 files +40 −12` | Files changed, and lines added and removed. |
| `2 other approvals`, `1 other change request` | Other reviewers' latest reviews. On your own PRs it doesn't say "other". |
| `2/5 unresolved` | Unresolved review threads, out of all of them. |
| `conflicts` | The PR has merge conflicts. |

## Refreshing

The dashboard refreshes every 5 minutes, and when you click **↻**. Refreshes pause while you're away (no input for 5 minutes, or the screen is locked) and catch up when you're back. Opening the popup or side panel also refreshes if the data is more than a minute old.

## Tabs

Clicking a PR switches to a tab already open on it, or opens a new one. Thread links take that tab to the comment. Middle-clicks and clicks with a modifier key (Ctrl, ⌘, Shift or Alt) work as usual.

New tabs go into a collapsed tab group named after the PR's section. After each refresh:

- If a PR has moved to another section, its tab moves to that section's group, even if it's the tab you're on.
- If a PR has left the dashboard (merged, closed or no longer needing you), the extension closes the tab it opened for it. It leaves the tab open if you're looking at it, have moved it out of the group or have navigated it to another page.

Tabs restored after Chrome restarts are never closed automatically. If you change a group's colour, it's remembered and used the next time that section's group is created.

## Popup and side panel

- **⇥** moves the dashboard to the side panel, and from then on the toolbar button opens and closes the side panel. **⇤** switches back to the popup. Chrome closes the side panel when the extension is updated or reloaded, so click the toolbar button to bring it back.
- **A−** and **A+** change the text size, and **A** resets it.
- **⚙** opens the settings.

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
