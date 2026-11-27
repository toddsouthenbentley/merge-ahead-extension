// @ts-check

/**
 * @typedef {import("./github.js").Dashboard} Dashboard
 * @typedef {"reviewRequested" | "awaitingReply" | "involved" | "mine"} SectionKey
 * @typedef {`${chrome.tabGroups.Color}`} GroupColor
 */

/**
 * Dashboard sections, in priority order: a PR in more than one section is grouped under the first.
 * `color` is the default; colours you pick in Chrome are remembered (see `rememberGroupColor`).
 * @type {{ key: SectionKey, title: string, color: GroupColor }[]}
 */
export const SECTIONS = [
  { key: "awaitingReply", title: "Awaiting my reply", color: "yellow" },
  { key: "reviewRequested", title: "Review requested", color: "blue" },
  { key: "involved", title: "Participating", color: "grey" },
  { key: "mine", title: "My open PRs", color: "green" },
];

const GROUP_TITLES = new Set(SECTIONS.map((section) => section.title));

/** `chrome.storage.session` key prefix for tabs opened from the dashboard; the value is the PR URL. */
const OPENED_TAB_PREFIX = "openedTab:";

/** @returns {Promise<Partial<Record<SectionKey, GroupColor>>>} */
async function savedColors() {
  const { groupColors } = await chrome.storage.local.get("groupColors");
  return groupColors ?? {};
}

/**
 * Saves a section group's colour when it's changed in Chrome, so groups created later use it.
 * @param {chrome.tabGroups.TabGroup} group
 */
export async function rememberGroupColor(group) {
  const section = SECTIONS.find(({ title }) => title === group.title);
  if (!section) {
    return;
  }
  const colors = await savedColors();
  if ((colors[section.key] ?? section.color) !== group.color) {
    await chrome.storage.local.set({ groupColors: { ...colors, [section.key]: group.color } });
  }
}

/**
 * Whether the tab URL is the PR or any page under it (`/files`, `?…`, `#…`), ignoring case.
 * @param {string} tabUrl
 * @param {string} prUrl
 */
export function isPrTab(tabUrl, prUrl) {
  const tab = tabUrl.toLowerCase();
  const pr = prUrl.toLowerCase();
  return tab === pr || ["/", "?", "#"].some((separator) => tab.startsWith(pr + separator));
}

/**
 * Runs `action`, then collapses the group again if it was collapsed before: Chrome expands a group
 * when a tab is added to it or one of its tabs is activated.
 * @param {number} groupId
 * @param {() => Promise<unknown>} action
 */
export async function keepGroupCollapsed(groupId, action) {
  const wasCollapsed =
    groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && (await chrome.tabGroups.get(groupId)).collapsed;
  await action();
  if (wasCollapsed) {
    await chrome.tabGroups.update(groupId, { collapsed: true });
  }
}

/**
 * Adds a tab to the group for its PR's section, creating the group (collapsed) in the tab's window if needed,
 * and remembers which PR it was opened for so `closeStaleTabs` can close it later.
 * @param {chrome.tabs.Tab} tab
 * @param {string} prUrl
 * @param {Dashboard} dashboard
 */
export async function groupTab(tab, prUrl, dashboard) {
  const section = sectionFor(prUrl, dashboard);
  const tabId = tab.id;
  if (!section || tabId === undefined) {
    return;
  }
  await addToSectionGroup(tabId, tab.windowId, section);
  // One key per tab, so the popup and service worker never overwrite each other's entries.
  await chrome.storage.session.set({ [`${OPENED_TAB_PREFIX}${tabId}`]: prUrl });
}

/**
 * Moves tabs in the section groups to the group for their PR's current section, e.g. when a review request
 * becomes a thread awaiting your reply. This includes the tab you're on. Tabs outside the groups are left alone,
 * and tabs for PRs that left the dashboard are handled by `closeStaleTabs`.
 * @param {Dashboard} dashboard
 */
export async function regroupTabs(dashboard) {
  /** @type {Map<number, string>} */
  const groupTitles = new Map();
  for (const group of await chrome.tabGroups.query({})) {
    if (group.title && GROUP_TITLES.has(group.title)) {
      groupTitles.set(group.id, group.title);
    }
  }
  if (!groupTitles.size) {
    return;
  }
  const prUrls = SECTIONS.flatMap(({ key }) => dashboard[key].map((pr) => pr.url));
  // One at a time, so a group created for one tab is found for the next.
  for (const tab of await chrome.tabs.query({})) {
    const title = groupTitles.get(tab.groupId);
    const url = tab.url || tab.pendingUrl || "";
    const prUrl = title ? prUrls.find((pr) => isPrTab(url, pr)) : undefined;
    const section = prUrl ? sectionFor(prUrl, dashboard) : undefined;
    if (section && section.title !== title && tab.id !== undefined) {
      await addToSectionGroup(tab.id, tab.windowId, section);
    }
  }
}

/**
 * The section a PR is grouped under: the first one it's in.
 * @param {string} prUrl
 * @param {Dashboard} dashboard
 */
function sectionFor(prUrl, dashboard) {
  return SECTIONS.find(({ key }) => dashboard[key].some((pr) => pr.url === prUrl));
}

/**
 * Adds a tab to its window's group for the section, creating the group (collapsed) if needed.
 * @param {number} tabId
 * @param {number} windowId
 * @param {(typeof SECTIONS)[number]} section
 */
async function addToSectionGroup(tabId, windowId, section) {
  const [existing] = await chrome.tabGroups.query({ windowId, title: section.title });
  if (existing) {
    await keepGroupCollapsed(existing.id, () => chrome.tabs.group({ groupId: existing.id, tabIds: tabId }));
  } else {
    const groupId = await chrome.tabs.group({ tabIds: tabId, createProperties: { windowId } });
    const color = (await savedColors())[section.key] ?? section.color;
    await chrome.tabGroups.update(groupId, { title: section.title, color, collapsed: true });
  }
}

/**
 * Closes tabs the extension opened for a PR that's no longer on the dashboard. A tab is only closed if it's
 * still on that PR (any page of it) and still in one of the section groups, so tabs you've navigated elsewhere
 * or moved out of the groups are left alone. The tab you're on is skipped; a later refresh closes it.
 * @param {Dashboard} dashboard
 */
export async function closeStaleTabs(dashboard) {
  const stored = /** @type {Record<string, string>} */ (await chrome.storage.session.get(null));
  const opened = Object.entries(stored).filter(([key]) => key.startsWith(OPENED_TAB_PREFIX));
  if (!opened.length) {
    return;
  }
  const groups = await chrome.tabGroups.query({});
  const groupIds = new Set(groups.filter((group) => group.title && GROUP_TITLES.has(group.title)).map((group) => group.id));
  const onDashboard = new Set(SECTIONS.flatMap(({ key }) => dashboard[key].map((pr) => pr.url)));
  /** @type {string[]} */
  const forget = [];
  /** @type {number[]} */
  const stale = [];
  for (const [key, prUrl] of opened) {
    const tabId = Number(key.slice(OPENED_TAB_PREFIX.length));
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) {
      forget.push(key);
    } else if (
      !onDashboard.has(prUrl) &&
      !tab.active &&
      groupIds.has(tab.groupId) &&
      isPrTab(tab.url || tab.pendingUrl || "", prUrl)
    ) {
      stale.push(tabId);
      forget.push(key);
    }
  }
  if (stale.length) {
    await chrome.tabs.remove(stale);
  }
  if (forget.length) {
    await chrome.storage.session.remove(forget);
  }
}
