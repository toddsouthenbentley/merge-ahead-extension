# Development notes

Notes for working on this extension, for people and coding agents. See [README.md](README.md) for what it does and how to install it.

## Design

- **Token in memory only.** The GitHub token lives in `chrome.storage.session`, which is never written to disk. Only non-sensitive data is written to disk: the font size, tab group colours and whether to open the side panel in `chrome.storage.local`, and the repo and bot settings in `chrome.storage.sync`. Don't move the token to `storage.local` or `storage.sync`, and don't log it.
- **Only the service worker calls GitHub.** [`src/background.js`](src/background.js) fetches data and writes it to session storage. The popup and side panel ([`src/ui.js`](src/ui.js)) re-render when session storage changes, and ask for actions with messages: `refresh` and `setToken`. The options page ([`src/options.js`](src/options.js)) uses messages too: `suggestRepos`, `listOwners`, `listOwnerRepos` and `searchRepos` to find repos, and `clearToken` for its **Forget token** button.
- **Refreshes don't overlap.** A refresh that is already running is joined instead of starting another. A token change waits for it to finish, then runs again with the new token. Results are discarded if the token changed or was cleared during the request.
- **Refreshes pause while the user is away.** The alarm's refresh is skipped unless `chrome.idle` reports `active` (idle and locked both count as away, and the idle threshold is the refresh interval). When the state goes back to `active`, the service worker refreshes if the dashboard is older than the interval. Opening the popup or side panel sends `refresh` with `maxAgeMinutes: 1`, so what's shown is never far behind. There's no check for battery power: extensions can only read it through an offscreen document, and skipping refreshes while away already saves most of the requests.
- **Any GraphQL error fails the whole refresh.** GitHub can return partial data, for example with PRs hidden by SAML SSO, which would silently drop PRs. A 401 also clears the token so the UI asks for a new one.
- **Optional gh helper.** [`native-host/install.sh`](native-host/install.sh) (macOS, Linux) and [`native-host/install.ps1`](native-host/install.ps1) (Windows) install a native messaging host (`merge_ahead.gh_token`) that replies to any message with `{"token": …}` from `gh auth token`, or `{"error": …}`. When a refresh starts with no token, the service worker asks it, inside the refresh so it can't race a pasted token. A failed `sendNativeMessage` means it isn't installed, and is silent. `helperOff` in session storage stops it asking after **Forget token**, or after GitHub rejects the helper's token (a rejected pasted token falls back to the helper). The helper bakes in `gh`'s full path because Chrome doesn't give it the shell's `PATH`, and it must never print the token anywhere but its reply. On Windows, Chrome can only start an `.exe`, `.bat` or `.cmd`, so the helper is a `.bat` that runs PowerShell with `-EncodedCommand`: execution policies block script files but not commands. Keep the two installers' helpers in step. The manifest has no `key`: adding one would change the extension ID, and with it lose the settings in `storage.sync` and `storage.local`.
- **One UI, two pages.** [`src/popup.html`](src/popup.html) and [`src/panel.html`](src/panel.html) differ only in `data-view`, and both load `ui.js`. Moving to the side panel (⇥) sets `preferPanel` in `storage.local`. While it's set, the service worker clears the action's popup and sets `openPanelOnActionClick`, re-applying both whenever it starts, so the toolbar button opens the panel even after an update. ⇤ in the panel clears it.
- **No build step.** Plain ES modules with `// @ts-check` and JSDoc types, loaded directly from `src/`. `pnpm check` runs TypeScript as a type check only.
- **Settings and queries.** [`src/config.js`](src/config.js) builds the search queries from the settings and holds the defaults and the list of bots. It uses no Chrome APIs. [`src/settings.js`](src/settings.js) loads and saves the settings in `chrome.storage.sync`, and the service worker refreshes when they change. The fetching, filtering and repo-discovery logic is in [`src/github.js`](src/github.js), which also uses no Chrome APIs, so you can run it in Node. [`src/dom.js`](src/dom.js) has the small element helpers shared by `ui.js` and `options.js`.
- **Tab groups** are handled in [`src/tabs.js`](src/tabs.js), which also holds the section titles shared with the UI. `ui.js` groups a tab when it opens a new one, and records the tab's PR in `chrome.storage.session` (one `openedTab:<id>` key per tab). `background.js` closes stale tabs after each successful refresh. Before that, it moves tabs in the section groups whose PR changed section to the right group, including the active tab. It finds these by group title and URL rather than the tab records, so restored tabs are moved too; moving isn't destructive. New tabs join existing groups by title, including groups Chrome restores on restart. The tab records don't survive a restart, so restored tabs are never closed automatically.

## Gotchas

- **Chrome shrinks extension page text.** Extension pages get `body { font-size: 75% }` from Chrome's built-in stylesheet. [`src/ui.css`](src/ui.css) resets it to `1rem`. Keep sizes in `rem`/`em` so the A−/A+ buttons scale everything.
- **`chrome.sidePanel.open()` needs a user gesture.** Call it synchronously in the click handler, before any `await`. That's why `ui.js` fetches the window ID when the page loads.
- **GraphQL node limit.** The "involved" search uses pages of 25, with 100 threads × 100 comments per PR, to stay under GitHub's limit on nodes per query. Don't raise the page size. Every search also fetches each PR's stats (`PR_FIELDS` in `github.js`): up to 100 reviews (twice: latest per reviewer with and without comment-only reviews) and 100 threads, plus the latest commit's check status.
- **Repo scope in searches.** Each picked repo adds a `repo:` qualifier and each picked account a `user:` qualifier (`user:` also works for organisations). GitHub ORs repeated qualifiers, and a query of about 1,000 characters (26 repos) has been checked to work without being cut short. No repos picked means no qualifier, which searches every repo.
- **Popup size.** Chrome caps popups at 800×600px.
- **Icon.** The PNGs in [`src/icons/`](src/icons) are rendered from `icon.svg`, because Chrome needs PNG icons. After editing the SVG, re-render 16, 32, 48 and 128px versions, for example with `@resvg/resvg-js` in a throwaway folder. The toolbar badge covers the icon's bottom-right corner, so the merge sign is mirrored to keep its merging lane visible.
- **Links.** A plain left-click is intercepted to reuse a tab already open on the PR. Modifier clicks and middle clicks keep the browser's default, and aren't grouped. Tab matching ignores case and treats any URL under the PR (`/files`, `?…`, `#…`) as the same PR.
- **Closing stale tabs is destructive.** It only closes tabs the extension opened, and only while they're still on that PR and in one of its groups. It skips active tabs, and runs only after a refresh succeeds, so an error or partial result never closes tabs. Keep those guards. **Forget token** removes only the token and dashboard keys, not the tab records.

## Testing

There are no committed tests yet. Earlier testing used throwaway Playwright scripts outside the repo.

**Ask before running browser tests.** Testing in Chromium with Playwright is usually unnecessary: the maintainer tests small, iterative changes by hand. Coding agents should suggest a Chromium test when it would be useful, for example for behaviour that's hard to check by hand or that may differ between browsers, and only run it with the maintainer's OK. `pnpm check` and Node tests of `github.js` don't need asking.

- **Use Playwright's Chromium, not Chrome.** Branded Chrome ignores `--load-extension`. Launch Chromium with the extension loaded:

  ```js
  const context = await chromium.launchPersistentContext(tempProfileDir, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${srcDir}`, `--load-extension=${srcDir}`],
  });
  ```

- **Find the extension.** Get the extension ID from the service worker's URL (`context.serviceWorkers()`, or wait for the `serviceworker` event). Then open `chrome-extension://<id>/panel.html`.
- **Use the panel page for click tests.** The popup closes itself after opening a link.
- **Use a real token from an environment variable**, for example `GH_TOKEN_VALUE="$(gh auth token)" node test.mjs`, and never print it.
- **Check `disabled` rather than clicking disabled buttons.** Playwright waits 30 seconds before giving up on them.
- **Test `github.js` in Node** by importing `fetchDashboard` and calling it with a token and settings, for example `DEFAULT_SETTINGS` from `config.js` with some `repos`. Compare its output with the queries from `buildQueries` run through `gh api graphql`. The repo-discovery functions (`fetchActivityRepos`, `fetchOwners`, `fetchOwnerRepos`, `searchRepos`) can be tested the same way.
- **Test the gh helper outside Chrome** by running it from Node with a minimal environment, the way Chrome does (`env: { HOME, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }`). Check that the 4-byte little-endian length matches the JSON after it, and compare the token with `gh auth token` in code rather than printing it. Playwright's Chromium reads native messaging hosts from its own folder (`~/Library/Application Support/Chromium/NativeMessagingHosts` on macOS), not Chrome's.

## Making changes

1. Edit files in `src/`.
2. Run `pnpm check`.
3. Click the reload icon on the extension's card in `chrome://extensions`. Reloading clears the in-memory token, so paste it again, unless the gh helper is installed.
4. Update [README.md](README.md) if behaviour or setup changes, and this file if the design or gotchas change.

## Follow-ups

- **Test the gh helper on Windows.** `native-host/install.ps1` hasn't been run yet; the gh helper has only been tested on macOS. On a Windows VM, check:
  - the ID it prints matches `chrome://extensions`;
  - the helper's reply has a correct length prefix and nothing else on stdout. This checks both without printing the token:

    ```powershell
    $psi = New-Object Diagnostics.ProcessStartInfo "$env:LOCALAPPDATA\Merge Ahead\gh-token.bat"
    $psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true
    $p = [Diagnostics.Process]::Start($psi); $p.StandardInput.Close()
    $ms = New-Object IO.MemoryStream; $p.StandardOutput.BaseStream.CopyTo($ms); $b = $ms.ToArray()
    $reply = [Text.Encoding]::UTF8.GetString($b, 4, $b.Length - 4) | ConvertFrom-Json
    "declared $([BitConverter]::ToInt32($b, 0)), actual $($b.Length - 4), matches gh: $($reply.token -eq (gh auth token))"
    ```
  - reloading the extension signs in without pasting;
  - `-Uninstall` removes the registry key and the folder.
- **Edge support (not planned for now).** The extension should work unchanged in Edge. On Windows, Edge falls back to Chrome's native messaging registry key, so `install.ps1` probably already covers it. On macOS and Linux, Edge only reads its own folder (`~/Library/Application Support/Microsoft Edge/NativeMessagingHosts/`, `~/.config/microsoft-edge/NativeMessagingHosts/`), so `install.sh` would also need to write the host file there. The UI and settings page also say "Chrome" in places.
