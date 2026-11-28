// @ts-check
import { BOT_AUTHORS } from "./config.js";
import { el } from "./dom.js";
import { loadSettings, onSettingsChanged, saveSettings } from "./settings.js";

/**
 * @typedef {import("./config.js").Settings} Settings
 * @typedef {import("./github.js").RepoInfo} RepoInfo
 * @typedef {import("./background.js").Message} Message
 * @typedef {import("./background.js").MessageResponse} MessageResponse
 * @typedef {import("./background.js").SessionState} SessionState
 */

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {new () => T} type
 */
function byId(id, type) {
  const element = document.getElementById(id);
  if (!(element instanceof type)) {
    throw new Error(`Missing #${id}`);
  }
  return element;
}

const selectedList = byId("selected", HTMLUListElement);
const suggestedList = byId("suggested", HTMLUListElement);
const searchInput = byId("search", HTMLInputElement);
const searchList = byId("search-results", HTMLUListElement);
const ownerSelect = byId("owner", HTMLSelectElement);
const addOwnerButton = byId("add-owner", HTMLButtonElement);
const filterInput = byId("filter", HTMLInputElement);
const ownerReposList = byId("owner-repos", HTMLUListElement);
const botsBox = byId("bots", HTMLDivElement);
const discoveryError = byId("discovery-error", HTMLParagraphElement);
const tokenStatus = byId("token-status", HTMLSpanElement);
const forgetButton = byId("forget-token", HTMLButtonElement);

// Long lists (an organisation can have hundreds of repos) are cut off; the filter narrows them.
const MAX_SHOWN = 200;

let settings = await loadSettings();
/** @type {(RepoInfo & { prCount?: number })[] | null} null while loading. */
let suggestions = null;
/** @type {RepoInfo[] | null} */
let searchResults = [];
/** @type {string[]} */
let owners = [];
/** @type {RepoInfo[] | null} */
let ownerRepos = null;
let discoveryFailed = false;

/**
 * Asks the service worker, which makes all GitHub calls.
 * @param {Message} message
 */
async function request(message) {
  const response = /** @type {MessageResponse} */ (await chrome.runtime.sendMessage(message));
  if (!response.ok) {
    throw new Error(response.error);
  }
  return response;
}

/** @param {unknown} error */
function showError(error) {
  discoveryError.hidden = !error;
  discoveryError.textContent = error instanceof Error ? error.message : error ? String(error) : "";
}

/** @param {string} a @param {string} b */
const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" });

/** @param {string} a @param {string} b */
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** @param {Partial<Settings>} changes */
function save(changes) {
  saveSettings(changes).catch(showError);
}

/** @param {string} name "owner/name" */
function addedLabel(name) {
  if (settings.repos.some((repo) => same(repo, name))) {
    return "Added";
  }
  const owner = name.split("/")[0];
  return settings.owners.some((selected) => same(selected, owner)) ? `In all of ${owner}` : null;
}

/**
 * @param {RepoInfo & { prCount?: number }} repo
 */
function repoItem(repo) {
  const added = addedLabel(repo.name);
  const button = el("button", { type: "button", disabled: Boolean(added) }, added ?? "Add");
  button.addEventListener("click", () => save({ repos: [...settings.repos, repo.name].sort(byName) }));
  const details = [
    repo.prCount ? `${repo.prCount} PR${repo.prCount === 1 ? "" : "s"}` : null,
    repo.isPrivate ? "private" : null,
    repo.description,
  ].filter(Boolean);
  return el(
    "li",
    {},
    el("span", { className: "name" }, repo.name),
    el("span", { className: "description", title: repo.description ?? "" }, details.join(" · ")),
    button,
  );
}

/**
 * @param {HTMLUListElement} list
 * @param {RepoInfo[] | null} repos null while loading.
 * @param {string} emptyText
 */
function renderRepos(list, repos, emptyText) {
  /** @param {string} text */
  const note = (text) => el("li", { className: "empty" }, text);
  if (repos === null) {
    list.replaceChildren(note("Loading…"));
  } else if (!repos.length) {
    list.replaceChildren(...(emptyText && !discoveryFailed ? [note(emptyText)] : []));
  } else {
    const more = repos.length - MAX_SHOWN;
    list.replaceChildren(
      ...repos.slice(0, MAX_SHOWN).map(repoItem),
      ...(more > 0 ? [note(`${more} more. Filter to narrow the list.`)] : []),
    );
  }
}

function renderSelected() {
  /**
   * @param {string} label
   * @param {Partial<Settings>} changes Settings without this entry.
   */
  const item = (label, changes) => {
    const button = el("button", { type: "button" }, "Remove");
    button.addEventListener("click", () => save(changes));
    return el("li", {}, el("span", { className: "name" }, label), button);
  };
  const items = [
    ...settings.owners.map((owner) =>
      item(`All of ${owner}`, { owners: settings.owners.filter((selected) => selected !== owner) }),
    ),
    ...settings.repos.map((repo) => item(repo, { repos: settings.repos.filter((selected) => selected !== repo) })),
  ];
  selectedList.replaceChildren(
    ...(items.length ? items : [el("li", { className: "empty" }, "None: showing PRs from every repository.")]),
  );
}

function renderBots() {
  botsBox.replaceChildren(
    ...BOT_AUTHORS.map((bot) => {
      const input = el("input", { type: "checkbox", checked: settings.excludedAuthors.includes(bot.login) });
      input.addEventListener("change", () => {
        const others = settings.excludedAuthors.filter((login) => login !== bot.login);
        save({ excludedAuthors: input.checked ? [...others, bot.login] : others });
      });
      return el("label", {}, input, ` ${bot.label}`);
    }),
  );
}

function renderOwner() {
  const owner = ownerSelect.value;
  const added = Boolean(owner) && settings.owners.some((selected) => same(selected, owner));
  addOwnerButton.textContent = owner ? (added ? `All of ${owner} added` : `Add all of ${owner}`) : "Add all";
  addOwnerButton.disabled = !owner || added;
  const filter = filterInput.value.trim().toLowerCase();
  const filtered = ownerRepos && ownerRepos.filter((repo) => repo.name.toLowerCase().includes(filter));
  renderRepos(ownerReposList, owner ? filtered : [], filter ? "No matching repositories." : "No repositories.");
}

function render() {
  renderSelected();
  renderBots();
  renderRepos(suggestedList, suggestions, "No PRs in the last six months.");
  renderRepos(searchList, searchResults, searchInput.value.trim() ? "No matching repositories." : "");
  renderOwner();
}

async function loadOwnerRepos() {
  const owner = ownerSelect.value;
  ownerRepos = null;
  render();
  try {
    const { repos = [] } = await request({ type: "listOwnerRepos", owner });
    if (ownerSelect.value === owner) {
      ownerRepos = repos;
    }
  } catch (error) {
    showError(error);
    ownerRepos = [];
  }
  render();
}

async function loadDiscovery() {
  showError(null);
  discoveryFailed = false;
  suggestions = null;
  ownerRepos = null;
  render();
  try {
    const [suggested, listed] = await Promise.all([
      request({ type: "suggestRepos" }),
      request({ type: "listOwners" }),
    ]);
    suggestions = suggested.suggestions ?? [];
    owners = listed.owners ?? [];
    ownerSelect.replaceChildren(
      ...owners.map((owner, index) => el("option", { value: owner }, index === 0 ? `${owner} (you)` : owner)),
    );
    await loadOwnerRepos();
  } catch (error) {
    showError(error);
    discoveryFailed = true;
    suggestions = [];
    ownerRepos = [];
    render();
  }
}

async function renderToken() {
  const { token, login, tokenFromHelper } = /** @type {SessionState} */ (
    await chrome.storage.session.get(["token", "login", "tokenFromHelper"])
  );
  tokenStatus.textContent = token
    ? `Signed in as ${login ?? "an unknown user"}${tokenFromHelper ? ", with the token from gh" : ""}.`
    : "No token.";
  forgetButton.disabled = !token;
}

/** @type {ReturnType<typeof setTimeout> | undefined} */
let searchTimer;
let searchId = 0;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const text = searchInput.value.trim();
  const id = ++searchId;
  if (!text) {
    searchResults = [];
    render();
    return;
  }
  searchTimer = setTimeout(async () => {
    searchResults = null;
    render();
    try {
      const { repos = [] } = await request({ type: "searchRepos", text, owners });
      if (id === searchId) {
        searchResults = repos;
      }
    } catch (error) {
      if (id === searchId) {
        showError(error);
        searchResults = [];
      }
    }
    render();
  }, 300);
});

ownerSelect.addEventListener("change", () => {
  filterInput.value = "";
  void loadOwnerRepos();
});
filterInput.addEventListener("input", renderOwner);
addOwnerButton.addEventListener("click", () => {
  save({ owners: [...settings.owners, ownerSelect.value].sort(byName) });
});
forgetButton.addEventListener("click", () => {
  request({ type: "clearToken" }).catch(showError);
});

onSettingsChanged((changed) => {
  settings = changed;
  render();
});
// Discovery needs the token, which may be added, replaced or forgotten while this page is open.
chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.token || changes.login) {
    void renderToken();
  }
  if (changes.token) {
    void loadDiscovery();
  }
});

render();
void renderToken();
void loadDiscovery();
