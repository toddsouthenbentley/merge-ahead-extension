// @ts-check

/**
 * User settings, saved in chrome.storage.sync (see settings.js).
 * @typedef {{
 *   repos: string[],
 *   owners: string[],
 *   excludedAuthors: string[],
 * }} Settings `repos` are "owner/name"; `owners` are whole users or organisations. Both empty means all repos.
 */

/** Bot accounts whose PRs can be hidden in the settings. */
export const BOT_AUTHORS = [
  { login: "app/dependabot", label: "Dependabot" },
  { login: "app/github-actions", label: "GitHub Actions" },
];

/** @type {Settings} */
export const DEFAULT_SETTINGS = {
  repos: [],
  owners: [],
  excludedAuthors: BOT_AUTHORS.map((bot) => bot.login),
};

export const REFRESH_MINUTES = 5;

/**
 * GitHub search queries for the dashboard sections.
 * @param {Settings} settings
 */
export function buildQueries({ repos, owners, excludedAuthors }) {
  // Repeated repo:/user: qualifiers are ORed by GitHub search.
  const scope = [...repos.map((repo) => `repo:${repo}`), ...owners.map((owner) => `user:${owner}`)];
  const notAuthors = excludedAuthors.map((author) => `-author:${author}`);
  /** @param {string[]} terms */
  const query = (...terms) => [...scope, "is:pr is:open -is:draft", ...terms].join(" ");
  return {
    reviewRequested: query("user-review-requested:@me", ...notAuthors),
    involved: query("involves:@me -author:@me", ...notAuthors),
    mine: query("author:@me"),
  };
}
