// @ts-check
import { REFRESH_MINUTES } from "./config.js";
import {
  fetchActivityRepos,
  fetchDashboard,
  fetchOwnerRepos,
  fetchOwners,
  fetchViewerLogin,
  GitHubError,
  searchRepos,
} from "./github.js";
import { loadSettings, onSettingsChanged } from "./settings.js";
import { closeStaleTabs, regroupTabs, rememberGroupColor } from "./tabs.js";

/**
 * Everything lives in chrome.storage.session: it is held in memory, cleared when the browser
 * quits, and (by default) readable only by extension pages and this service worker.
 * @typedef {{
 *   token?: string,
 *   login?: string,
 *   dashboard?: import("./github.js").Dashboard,
 *   error?: string | null,
 *   loading?: boolean,
 *   tokenFromHelper?: boolean,
 *   helperOff?: boolean,
 * }} SessionState `tokenFromHelper` is whether the token came from the gh helper (see native-host/install.sh);
 *   `helperOff` stops asking it, after Forget token or when GitHub rejects its token.
 *
 * `maxAgeMinutes` on "refresh" skips it if the dashboard is newer than that.
 * @typedef {{ type: "refresh", maxAgeMinutes?: number } | { type: "setToken", token: string } | { type: "clearToken" }
 *   | { type: "suggestRepos" } | { type: "listOwners" } | { type: "listOwnerRepos", owner: string }
 *   | { type: "searchRepos", text: string, owners: string[] }} Message
 * @typedef {{
 *   ok: true,
 *   suggestions?: import("./github.js").RepoSuggestion[],
 *   repos?: import("./github.js").RepoInfo[],
 *   owners?: string[],
 * } | { ok: false, error: string }} MessageResponse
 */

const ALARM = "refresh";
const IDLE_SECONDS = REFRESH_MINUTES * 60;
const NATIVE_HOST = "merge_ahead.gh_token";
const session = chrome.storage.session;

/** @type {Promise<void> | null} */
let inFlight = null;
let rerun = false;

chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);

chrome.idle.setDetectionInterval(IDLE_SECONDS);

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) {
    void refreshIfActive();
  }
});

// Catch up on refreshes skipped while the user was away.
chrome.idle.onStateChanged.addListener((state) => {
  if (state === "active") {
    void refreshIfStale(REFRESH_MINUTES);
  }
});

chrome.tabGroups.onUpdated.addListener((group) => {
  rememberGroupColor(group).catch((error) => console.warn("Couldn't save the group colour", error));
});

onSettingsChanged(() => void refresh({ restart: true }));

void applyToolbarButton();
chrome.storage.local.onChanged.addListener((changes) => {
  if (changes.preferPanel) {
    void applyToolbarButton();
  }
});

chrome.runtime.onMessage.addListener((/** @type {Message} */ message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) {
    return false;
  }
  handleMessage(message).then(sendResponse, (error) => sendResponse({ ok: false, error: errorMessage(error) }));
  return true;
});

/**
 * Makes the toolbar button open the side panel instead of the popup once the user has moved to the panel
 * (`preferPanel` in storage.local, which survives updates). Chrome doesn't keep a popup set with setPopup
 * across restarts, so this runs whenever the service worker starts.
 */
async function applyToolbarButton() {
  const { preferPanel } = await chrome.storage.local.get("preferPanel");
  await chrome.action.setPopup({ popup: preferPanel ? "" : "popup.html" });
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: preferPanel === true });
}

async function start() {
  // Alarms aren't guaranteed to survive a browser restart; creating it again replaces any existing one.
  await chrome.alarms.create(ALARM, { periodInMinutes: REFRESH_MINUTES });
  await refresh();
}

/**
 * @param {Message} message
 * @returns {Promise<MessageResponse>}
 */
async function handleMessage(message) {
  switch (message.type) {
    case "refresh":
      await (message.maxAgeMinutes === undefined ? refresh() : refreshIfStale(message.maxAgeMinutes));
      return { ok: true };
    case "setToken": {
      const token = message.token.trim();
      if (!token) {
        return { ok: false, error: "Enter a token." };
      }
      const login = await fetchViewerLogin(token);
      await session.set({ token, login, error: null, tokenFromHelper: false, helperOff: false });
      void refresh({ restart: true });
      return { ok: true };
    }
    case "clearToken":
      // Not session.clear(): that would also forget which tabs were opened from the dashboard.
      await session.remove(["token", "login", "dashboard", "error", "loading", "tokenFromHelper"]);
      // Otherwise the next refresh would get the token straight back from the helper.
      await session.set({ helperOff: true });
      await updateBadge({});
      return { ok: true };
    case "suggestRepos":
      return { ok: true, suggestions: await fetchActivityRepos(await requireToken()) };
    case "listOwners":
      return { ok: true, owners: await fetchOwners(await requireToken()) };
    case "listOwnerRepos":
      return { ok: true, repos: await fetchOwnerRepos(await requireToken(), message.owner) };
    case "searchRepos":
      return { ok: true, repos: await searchRepos(await requireToken(), message.text, message.owners) };
  }
}

async function requireToken() {
  const { token } = /** @type {SessionState} */ (await session.get("token"));
  if (!token) {
    throw new Error("Add your GitHub token in the extension's popup first.");
  }
  return token;
}

/** Skips the refresh while the user is idle or the screen is locked. */
async function refreshIfActive() {
  if ((await chrome.idle.queryState(IDLE_SECONDS)) === "active") {
    await refresh();
  }
}

/** @param {number} maxAgeMinutes */
async function refreshIfStale(maxAgeMinutes) {
  const { dashboard } = /** @type {SessionState} */ (await session.get("dashboard"));
  if (dashboard && Date.now() - Date.parse(dashboard.fetchedAt) < maxAgeMinutes * 60_000) {
    return;
  }
  await refresh();
}

/**
 * Joins a refresh that is already running instead of starting another one.
 * @param {{ restart?: boolean }} [options] Run again once the current refresh ends, e.g. because the token changed.
 */
function refresh({ restart = false } = {}) {
  if (inFlight) {
    rerun ||= restart;
    return inFlight;
  }
  inFlight = (async () => {
    do {
      rerun = false;
      await doRefresh();
    } while (rerun);
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function doRefresh() {
  const token = (/** @type {SessionState} */ (await session.get("token"))).token ?? (await tokenFromHelper());
  if (!token) {
    await session.set({ loading: false });
    await updateBadge({});
    return;
  }
  await session.set({ loading: true });
  /** @type {SessionState} */
  let update;
  let rejected = false;
  try {
    update = { dashboard: await fetchDashboard(token, await loadSettings()), error: null };
  } catch (error) {
    rejected = error instanceof GitHubError && error.status === 401;
    update = { error: errorMessage(error) };
  }
  // The token may have been cleared or replaced while the request was running.
  if ((/** @type {SessionState} */ (await session.get("token"))).token !== token) {
    return;
  }
  if (rejected) {
    const { tokenFromHelper } = /** @type {SessionState} */ (await session.get("tokenFromHelper"));
    await session.remove(["token", "dashboard", "tokenFromHelper"]);
    // A rejected pasted token falls back to the helper; a rejected helper token would only come back again.
    if (tokenFromHelper) {
      await session.set({ helperOff: true });
    }
  }
  await session.set({ ...update, loading: false });
  await updateBadge(/** @type {SessionState} */ (await session.get(["token", "dashboard", "error"])));
  if (update.dashboard) {
    await regroupTabs(update.dashboard).catch((error) => console.warn("Couldn't move PR tabs between groups", error));
    await closeStaleTabs(update.dashboard).catch((error) => console.warn("Couldn't close stale PR tabs", error));
  }
}

/**
 * Gets a token from the optional native helper, which runs `gh auth token` (see native-host/install.sh),
 * and saves it like a pasted one.
 * @returns {Promise<string | undefined>} Undefined if the helper isn't installed, is off, or fails.
 */
async function tokenFromHelper() {
  if ((/** @type {SessionState} */ (await session.get("helperOff"))).helperOff) {
    return undefined;
  }
  /** @type {{ token?: string, error?: string } | undefined} */
  let reply;
  try {
    reply = await chrome.runtime.sendNativeMessage(NATIVE_HOST, {});
  } catch {
    // Not installed: fall back to pasting.
    return undefined;
  }
  if (!reply?.token) {
    await session.set({ error: `Couldn't get a token from gh: ${reply?.error ?? "no reply"}` });
    return undefined;
  }
  const { token } = reply;
  let login;
  try {
    login = await fetchViewerLogin(token);
  } catch (error) {
    if (error instanceof GitHubError && error.status === 401) {
      await session.set({ helperOff: true });
    }
    await session.set({ error: `gh's token didn't work: ${errorMessage(error)}` });
    return undefined;
  }
  // A token pasted, or Forget token clicked, while the helper was running wins.
  const current = /** @type {SessionState} */ (await session.get(["token", "helperOff"]));
  if (current.token || current.helperOff) {
    return undefined;
  }
  await session.set({ token, login, error: null, tokenFromHelper: true });
  return token;
}

/** @param {SessionState} state */
async function updateBadge({ token, dashboard, error }) {
  if (!token) {
    await setBadge("?", "#6e7781", "Merge Ahead: enter a GitHub token");
  } else if (error) {
    await setBadge("!", "#cf222e", `Merge Ahead: ${error}`);
  } else if (dashboard) {
    const waiting = new Set([...dashboard.reviewRequested, ...dashboard.awaitingReply].map((pr) => pr.url)).size;
    const title = [
      `${dashboard.reviewRequested.length} review requested`,
      `${dashboard.awaitingReply.length} awaiting your reply`,
      `${dashboard.involved.length} participating`,
      `${dashboard.mine.length} of your open PRs`,
    ].join("\n");
    await setBadge(waiting ? String(waiting) : "", "#0969da", `Merge Ahead\n${title}`);
  }
}

/**
 * @param {string} text
 * @param {string} color
 * @param {string} title
 */
async function setBadge(text, color, title) {
  await Promise.all([
    chrome.action.setBadgeText({ text }),
    chrome.action.setBadgeBackgroundColor({ color }),
    chrome.action.setTitle({ title }),
  ]);
}

/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
