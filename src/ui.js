// @ts-check
import { groupTab, isPrTab, keepGroupCollapsed, SECTIONS } from "./tabs.js";

/**
 * @typedef {import("./background.js").SessionState} SessionState
 * @typedef {import("./background.js").Message} Message
 * @typedef {import("./background.js").MessageResponse} MessageResponse
 * @typedef {import("./github.js").PullRequest} PullRequest
 * @typedef {import("./tabs.js").SectionKey} SectionKey
 */

const SECTION_TITLES = Object.fromEntries(SECTIONS.map(({ key, title }) => [key, title]));

const isPopup = document.body.dataset.view === "popup";
const app = /** @type {HTMLElement} */ (document.getElementById("app"));

// sidePanel.open() must run synchronously in the click handler to keep the user gesture.
/** @type {number | undefined} */
let windowId;
void chrome.windows.getCurrent().then((window) => {
  windowId = window.id;
});

/** @type {string | null} */
let tokenFormError = null;

const DEFAULT_FONT_SIZE = 16;
const MIN_FONT_SIZE = 11;
const MAX_FONT_SIZE = 28;
let fontSize = DEFAULT_FONT_SIZE;

/** @param {number} size */
function clampFontSize(size) {
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size));
}

/** @param {unknown} size The stored value, if any. */
function applyFontSize(size) {
  fontSize = typeof size === "number" ? clampFontSize(size) : DEFAULT_FONT_SIZE;
  // All other sizes in ui.css are relative to this.
  document.documentElement.style.fontSize = `${fontSize}px`;
}

/** @param {number} delta */
function changeFontSize(delta) {
  // Persisted (it isn't sensitive) and shared by the popup and side panel via storage.local.onChanged.
  void chrome.storage.local.set({ fontSize: clampFontSize(fontSize + delta) });
}

/**
 * @param {Message} message
 * @returns {Promise<MessageResponse>}
 */
function send(message) {
  return chrome.runtime.sendMessage(message);
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, unknown> & { dataset?: Record<string, string> }} [props] Element properties to assign.
 * @param {(Node | string | null | false)[]} children
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(tag, props = {}, ...children) {
  const { dataset, ...rest } = props;
  const element = Object.assign(document.createElement(tag), rest);
  Object.assign(element.dataset, dataset);
  element.append(...present(children));
  return element;
}

/**
 * @param {(Node | string | null | false)[]} children
 * @returns {(Node | string)[]}
 */
function present(children) {
  return children.filter((child) => child !== null && child !== false);
}

const relativeTime = new Intl.RelativeTimeFormat(undefined, { style: "narrow" });

/** @param {string} iso */
function ago(iso) {
  const minutes = Math.round((Date.parse(iso) - Date.now()) / 60_000);
  if (minutes === 0) {
    return "just now";
  }
  if (Math.abs(minutes) < 60) {
    return relativeTime.format(minutes, "minute");
  }
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) {
    return relativeTime.format(hours, "hour");
  }
  return relativeTime.format(Math.round(hours / 24), "day");
}

/**
 * Focuses a tab already showing the PR (any of its pages), otherwise opens a new tab in the
 * tab group for the PR's dashboard section. Comment links navigate the existing tab to the comment.
 * @param {string} url
 * @param {string} prUrl
 */
async function openLink(url, prUrl) {
  const tabs = await chrome.tabs.query({ url: "https://github.com/*" });
  const existing = tabs.find((tab) => isPrTab(tab.url ?? "", prUrl));
  if (existing?.id === undefined) {
    const tab = await chrome.tabs.create({ url });
    const { dashboard } = /** @type {SessionState} */ (await chrome.storage.session.get("dashboard"));
    if (dashboard) {
      // The tab is already open; failing to group it shouldn't stop the popup closing.
      await groupTab(tab, prUrl, dashboard).catch((error) => console.warn("Couldn't group the tab", error));
    }
    return;
  }
  const tabId = existing.id;
  await keepGroupCollapsed(existing.groupId, async () => {
    await chrome.tabs.update(tabId, url === prUrl ? { active: true } : { active: true, url });
    await chrome.windows.update(existing.windowId, { focused: true });
  });
}

/**
 * @param {string} url
 * @param {string} prUrl
 * @param {(Node | string)[]} children
 */
function link(url, prUrl, ...children) {
  return el("a", { href: url, target: "_blank", rel: "noreferrer", dataset: { pr: prUrl } }, ...children);
}

/**
 * @param {PullRequest} pr
 * @param {string} when
 * @param {HTMLElement | null} [extra]
 */
function prItem(pr, when, extra = null) {
  return el(
    "li",
    { className: "pr" },
    link(pr.url, pr.url, el("span", { className: "title" }, pr.title)),
    el("div", { className: "meta" }, `${pr.repo}#${pr.number} · ${pr.author} · ${when}`),
    extra,
  );
}

/**
 * @param {SectionKey} key
 * @param {string} description
 * @param {HTMLElement[]} items
 */
function section(key, description, items) {
  const title = SECTION_TITLES[key];
  return el(
    "details",
    { open: true, className: "section" },
    el("summary", { title: description }, title, el("span", { className: "count" }, String(items.length))),
    items.length ? el("ul", {}, ...items) : el("p", { className: "empty" }, "Nothing here."),
  );
}

/** @param {SessionState} state */
function dashboardView({ dashboard }) {
  if (!dashboard) {
    return null;
  }
  return el(
    "div",
    {},
    section(
      "reviewRequested",
      "Oldest ready-for-review first",
      dashboard.reviewRequested.map((pr) => prItem(pr, `ready ${ago(pr.readyAt)}`)),
    ),
    section(
      "awaitingReply",
      "Unresolved threads you commented on where someone else has the last word",
      dashboard.awaitingReply.map((pr) =>
        prItem(
          pr,
          `${pr.threads.length} thread${pr.threads.length === 1 ? "" : "s"}`,
          el(
            "ul",
            { className: "threads" },
            ...pr.threads.map((thread) =>
              el(
                "li",
                {},
                link(thread.lastUrl, pr.url, `${thread.path}:${thread.line ?? "?"}`),
                ` — ${thread.lastAuthor}, ${ago(thread.lastAt)}`,
              ),
            ),
          ),
        ),
      ),
    ),
    section(
      "involved",
      "Others' PRs you've commented on, been mentioned in or assigned to, and that aren't listed above, most recently updated first",
      dashboard.involved.map((pr) => prItem(pr, `updated ${ago(pr.updatedAt)}`)),
    ),
    section(
      "mine",
      "Your open, non-draft PRs, most recently updated first",
      dashboard.mine.map((pr) => prItem(pr, `updated ${ago(pr.updatedAt)}`)),
    ),
  );
}

function tokenForm() {
  const input = el("input", {
    type: "password",
    placeholder: "GitHub token",
    autocomplete: "off",
    spellcheck: false,
    required: true,
  });
  const button = el("button", { type: "submit" }, "Save");
  const form = el(
    "form",
    { className: "token-form" },
    el("label", {}, "GitHub token", el("div", { className: "row" }, input, button)),
    tokenFormError ? el("p", { className: "error" }, tokenFormError) : null,
    el("p", { className: "hint" }, "Held in memory only, and cleared when Chrome quits."),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    const response = await send({ type: "setToken", token: input.value });
    input.value = "";
    tokenFormError = response.ok ? null : response.error;
    await render();
  });
  queueMicrotask(() => input.focus());
  return form;
}

/** @param {SessionState} state */
function header({ token, login, dashboard, loading }) {
  const refreshButton = el("button", { title: "Refresh now", disabled: !token || loading }, "↻");
  refreshButton.addEventListener("click", () => void send({ type: "refresh" }));

  const panelButton = el("button", { title: "Open in side panel" }, "⇥");
  panelButton.addEventListener("click", () => {
    if (windowId !== undefined) {
      void chrome.sidePanel.open({ windowId }).then(() => window.close());
    }
  });

  const forgetButton = el("button", { title: "Forget the token" }, "Forget token");
  forgetButton.addEventListener("click", () => void send({ type: "clearToken" }));

  const smallerButton = el(
    "button",
    { title: `Smaller text (now ${fontSize}px)`, disabled: fontSize <= MIN_FONT_SIZE },
    "A−",
  );
  smallerButton.addEventListener("click", () => changeFontSize(-1));
  const resetButton = el(
    "button",
    { title: `Reset text size (${DEFAULT_FONT_SIZE}px)`, disabled: fontSize === DEFAULT_FONT_SIZE },
    "A",
  );
  resetButton.addEventListener("click", () => changeFontSize(DEFAULT_FONT_SIZE - fontSize));
  const largerButton = el(
    "button",
    { title: `Larger text (now ${fontSize}px)`, disabled: fontSize >= MAX_FONT_SIZE },
    "A+",
  );
  largerButton.addEventListener("click", () => changeFontSize(1));

  const status = loading ? "Refreshing…" : dashboard ? `Updated ${ago(dashboard.fetchedAt)}` : "";
  return el(
    "header",
    {},
    el("h1", {}, "PRs", login ? el("span", { className: "login" }, ` · ${login}`) : null),
    el("span", { className: "status" }, status),
    el(
      "div",
      { className: "actions" },
      token ? refreshButton : null,
      isPopup ? panelButton : null,
      smallerButton,
      resetButton,
      largerButton,
      token ? forgetButton : null,
    ),
  );
}

async function render() {
  const state = /** @type {SessionState} */ (
    await chrome.storage.session.get(["token", "login", "dashboard", "error", "loading"])
  );
  const focused = document.activeElement;
  // Don't wipe a token the user is in the middle of typing.
  if (!state.token && focused instanceof HTMLInputElement && focused.value) {
    return;
  }
  if (!state.token && state.error) {
    tokenFormError ??= state.error;
  }
  app.replaceChildren(
    ...present([
      header(state),
      state.error && state.token ? el("p", { className: "error" }, state.error) : null,
      state.token ? dashboardView(state) : tokenForm(),
    ]),
  );
}

app.addEventListener("click", (event) => {
  const anchor = event.target instanceof Element ? event.target.closest("a[data-pr]") : null;
  if (!(anchor instanceof HTMLAnchorElement) || event.button !== 0) {
    return;
  }
  // Modifier clicks keep the browser's default (e.g. ⌘-click for a background tab).
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  void openLink(anchor.href, /** @type {string} */ (anchor.dataset.pr)).then(() => {
    if (isPopup) {
      window.close();
    }
  });
});

chrome.storage.session.onChanged.addListener(() => void render());
chrome.storage.local.onChanged.addListener((changes) => {
  if (changes.fontSize) {
    applyFontSize(changes.fontSize.newValue);
    void render();
  }
});
setInterval(() => void render(), 60_000);
void chrome.storage.local.get("fontSize").then(({ fontSize: stored }) => {
  applyFontSize(stored);
  return render();
});
