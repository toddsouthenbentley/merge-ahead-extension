# PR Dashboard

A Chrome extension listing open pull requests in `iTwin/studio` and `iTwin/studio-apps` that need you:

- **Review requested**: your review is requested. Sorted by when each PR was marked ready for review, oldest first. PRs that were never drafts use their creation time.
- **Awaiting my reply**: unresolved review threads you commented on, where someone else has the last word. There's one link per thread.
- **Other involved**: open PRs that involve you and aren't in the sections above, most recently updated first.
- **My open PRs**: your own open, non-draft PRs, most recently updated first.

The toolbar badge shows how many PRs are in the first two sections. It refreshes every 5 minutes, and you can refresh manually with ↻.

Clicking a PR switches to a tab already open on that PR (any page of it), or opens a new tab. Thread links move the existing PR tab to the comment. ⌘-click and middle-click keep the browser's normal behaviour.

**A−** / **A+** change the text size (11–28px, default 16px), and **A** resets it to the default. The setting is saved and shared by the popup and side panel.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and select the `src` folder.
3. Pin the extension so its badge is visible.

After editing files, click the reload icon on the extension's card.

## Token

The token is held in `chrome.storage.session`: in memory only, never written to disk, and cleared when Chrome quits. Paste it again after each restart. If GitHub rejects the token, the extension forgets it and asks again.

To use your `gh` token:

```bash
gh auth token | pbcopy
# paste it into the extension, then clear the clipboard:
pbcopy < /dev/null
```

Any token that can read pull requests in both repos works, for example a fine-grained token with read-only **Pull requests** access.

## Configuration

Repositories, excluded authors, the search queries and the refresh interval are in [`src/config.js`](src/config.js).

## Type checking

```bash
pnpm install
pnpm check
```

See [AGENTS.md](AGENTS.md) for design notes, gotchas and how to test the extension.
