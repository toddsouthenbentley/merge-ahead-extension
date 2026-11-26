# Development notes

Notes for working on this extension, for people and coding agents. See [README.md](README.md) for what it does and how to install it.

## Design

- **Token in memory only.** The GitHub token lives in `chrome.storage.session`, which is never written to disk. Only non-sensitive settings (the font size and tab group colours) go in `chrome.storage.local`. Don't move the token to `storage.local` or log it.
- **Only the service worker calls GitHub.** [`src/background.js`](src/background.js) fetches data and writes it to session storage. The popup and side panel ([`src/ui.js`](src/ui.js)) re-render when session storage changes, and ask for actions with messages: `refresh`, `setToken` and `clearToken`.
- **Refreshes don't overlap.** A refresh that is already running is joined instead of starting another. A token change waits for it to finish, then runs again with the new token. Results are discarded if the token changed or was cleared during the request.
- **Any GraphQL error fails the whole refresh.** GitHub can return partial data, for example with PRs hidden by SAML SSO, which would silently drop PRs. A 401 also clears the token so the UI asks for a new one.
- **One UI, two pages.** [`src/popup.html`](src/popup.html) and [`src/panel.html`](src/panel.html) differ only in `data-view`, and both load `ui.js`.
- **No build step.** Plain ES modules with `// @ts-check` and JSDoc types, loaded directly from `src/`. `pnpm check` runs TypeScript as a type check only.
- **Queries and repos** are in [`src/config.js`](src/config.js). The fetching and filtering logic is in [`src/github.js`](src/github.js), which uses no Chrome APIs, so you can run it in Node.
- **Tab groups** are handled in [`src/tabs.js`](src/tabs.js), which also holds the section titles shared with the UI. `ui.js` groups a tab when it opens a new one, and records the tab's PR in `chrome.storage.session` (one `openedTab:<id>` key per tab). `background.js` closes stale tabs after each successful refresh. New tabs join existing groups by title, including groups Chrome restores on restart. The tab records don't survive a restart, so restored tabs are never closed automatically.

## Gotchas

- **Chrome shrinks extension page text.** Extension pages get `body { font-size: 75% }` from Chrome's built-in stylesheet. [`src/ui.css`](src/ui.css) resets it to `1rem`. Keep sizes in `rem`/`em` so the A−/A+ buttons scale everything.
- **`chrome.sidePanel.open()` needs a user gesture.** Call it synchronously in the click handler, before any `await`. That's why `ui.js` fetches the window ID when the page loads.
- **GraphQL node limit.** The "involved" search uses pages of 25, with 100 threads × 100 comments per PR, to stay under GitHub's limit on nodes per query. Don't raise the page size.
- **Popup size.** Chrome caps popups at 800×600px.
- **Icon.** The PNGs in [`src/icons/`](src/icons) are rendered from `icon.svg`, because Chrome needs PNG icons. After editing the SVG, re-render 16, 32, 48 and 128px versions, for example with `@resvg/resvg-js` in a throwaway folder. The toolbar badge covers the icon's bottom-right corner, so the glyph is mirrored to keep its green branch visible.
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
- **Test `github.js` in Node** by importing `fetchDashboard` and calling it with a token. Compare its output with the same queries run through `gh api graphql`.

## Making changes

1. Edit files in `src/`.
2. Run `pnpm check`.
3. Click the reload icon on the extension's card in `chrome://extensions`. Reloading clears the in-memory token, so paste it again.
4. Update [README.md](README.md) if behaviour or setup changes, and this file if the design or gotchas change.
