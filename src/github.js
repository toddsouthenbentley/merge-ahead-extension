// @ts-check
import { buildQueries } from "./config.js";

/**
 * @typedef {import("./config.js").Settings} Settings
 * @typedef {{
 *   checks: "passing" | "failing" | "pending" | null,
 *   files: number,
 *   additions: number,
 *   deletions: number,
 *   approvals: number,
 *   changesRequested: number,
 *   threads: number,
 *   unresolved: number,
 *   conflicts: boolean,
 *   yours: boolean,
 *   yourReview: YourReview,
 * }} PullRequestStats `checks` is null when the PR has no checks. `approvals` and `changesRequested` count others'
 *   latest reviews, not yours; `yours` is whether you opened the PR.
 * @typedef {"approved" | "approvedOutdated" | "changesRequested" | "notApproved" | null} YourReview Your latest
 *   review: "approvedOutdated" means commits were pushed after you approved, and "notApproved" that you only
 *   commented or your approval was dismissed. Null if you haven't reviewed.
 * @typedef {{
 *   repo: string,
 *   number: number,
 *   title: string,
 *   url: string,
 *   author: string,
 *   createdAt: string,
 *   updatedAt: string,
 *   stats: PullRequestStats,
 * }} PullRequest
 * @typedef {PullRequest & { readyAt: string }} ReviewRequest
 * @typedef {{ path: string, line: number | null, lastAuthor: string, lastUrl: string, lastAt: string }} Thread
 * @typedef {PullRequest & { threads: Thread[] }} AwaitingReply
 * @typedef {{
 *   login: string,
 *   fetchedAt: string,
 *   reviewRequested: ReviewRequest[],
 *   awaitingReply: AwaitingReply[],
 *   involved: PullRequest[],
 *   mine: PullRequest[],
 * }} Dashboard
 */

const ENDPOINT = "https://api.github.com/graphql";

// The involved query adds its own reviewThreads selection; GraphQL merges the two since the arguments match.
const PR_FIELDS = `number title url createdAt updatedAt author { login } repository { name }
  changedFiles additions deletions mergeable headRefOid
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  latestOpinionatedReviews(first: 100) { nodes { state author { login } commit { oid } } }
  latestReviews(first: 100) { nodes { author { login } } }
  reviewThreads(first: 100) { totalCount nodes { isResolved } }`;

const REVIEW_FIELDS = `${PR_FIELDS}
  timelineItems(itemTypes: READY_FOR_REVIEW_EVENT, last: 1) {
    nodes { ... on ReadyForReviewEvent { createdAt } }
  }`;

const INVOLVED_FIELDS = `${PR_FIELDS}
  reviewThreads(first: 100) {
    nodes {
      isResolved path line originalLine
      comments(last: 100) { nodes { author { login } url createdAt body } }
    }
  }`;

export class GitHubError extends Error {
  /**
   * @param {string} message
   * @param {number} status HTTP status of the response.
   */
  constructor(message, status) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
  }
}

/**
 * @param {string} token
 * @param {string} query
 * @param {Record<string, unknown>} [variables]
 * @returns {Promise<any>}
 */
async function graphql(token, query, variables = {}) {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) {
    const detail = response.status === 401 ? "the token was rejected" : response.statusText;
    throw new GitHubError(`GitHub API returned ${response.status}: ${detail}`, response.status);
  }
  const body = await response.json();
  // Partial data (e.g. nodes hidden by SAML SSO) would silently drop PRs, so treat any error as fatal.
  if (body.errors?.length) {
    throw new GitHubError(body.errors.map((/** @type {{ message: string }} */ e) => e.message).join("; "), response.status);
  }
  return body.data;
}

/** @param {string} token */
export async function fetchViewerLogin(token) {
  const data = await graphql(token, "query { viewer { login } }");
  return /** @type {string} */ (data.viewer.login);
}

/**
 * @param {string} token
 * @param {string} searchQuery
 * @param {number} pageSize
 * @param {string} fields
 * @returns {Promise<any[]>}
 */
async function searchPullRequests(token, searchQuery, pageSize, fields) {
  const query = `query($q: String!, $cursor: String) {
    search(query: $q, type: ISSUE, first: ${pageSize}, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { ... on PullRequest { ${fields} } }
    }
  }`;
  const nodes = [];
  /** @type {string | null} */
  let cursor = null;
  do {
    const { search } = await graphql(token, query, { q: searchQuery, cursor });
    nodes.push(...search.nodes.filter((/** @type {any} */ node) => node?.url));
    cursor = search.pageInfo.hasNextPage ? search.pageInfo.endCursor : null;
  } while (cursor);
  return nodes;
}

/** @type {Record<string, PullRequestStats["checks"]>} */
const CHECK_STATES = {
  SUCCESS: "passing",
  FAILURE: "failing",
  ERROR: "failing",
  PENDING: "pending",
  EXPECTED: "pending",
};

/**
 * @param {any} node
 * @param {(review: any) => boolean} isMine
 * @returns {YourReview}
 */
function yourReview(node, isMine) {
  // latestOpinionatedReviews keeps an approval even if you commented after it; latestReviews also has
  // comment-only and dismissed reviews, so it tells "commented" apart from "never reviewed".
  const opinion = node.latestOpinionatedReviews.nodes.find(isMine);
  if (opinion?.state === "APPROVED") {
    return opinion.commit && opinion.commit.oid !== node.headRefOid ? "approvedOutdated" : "approved";
  }
  if (opinion?.state === "CHANGES_REQUESTED") {
    return "changesRequested";
  }
  return node.latestReviews.nodes.some(isMine) ? "notApproved" : null;
}

/**
 * @param {any} node
 * @param {string} login The viewer, whose own reviews are reported separately from others'.
 * @returns {PullRequest}
 */
function toPullRequest(node, login) {
  const me = login.toLowerCase();
  /** @param {any} review */
  const isMine = (review) => review.author?.login?.toLowerCase() === me;
  const reviews = node.latestOpinionatedReviews.nodes.filter((/** @type {any} */ review) => !isMine(review));
  /** @param {string} state */
  const countReviews = (state) => reviews.filter((/** @type {any} */ review) => review.state === state).length;
  const rollup = node.commits.nodes[0]?.commit.statusCheckRollup;
  return {
    repo: node.repository.name,
    number: node.number,
    title: node.title,
    url: node.url,
    author: node.author?.login ?? "ghost",
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    stats: {
      checks: rollup ? (CHECK_STATES[rollup.state] ?? null) : null,
      files: node.changedFiles,
      additions: node.additions,
      deletions: node.deletions,
      approvals: countReviews("APPROVED"),
      changesRequested: countReviews("CHANGES_REQUESTED"),
      threads: node.reviewThreads.totalCount,
      unresolved: node.reviewThreads.nodes.filter((/** @type {any} */ thread) => !thread.isResolved).length,
      // UNKNOWN while GitHub is still working it out.
      conflicts: node.mergeable === "CONFLICTING",
      yours: node.author?.login?.toLowerCase() === me,
      yourReview: yourReview(node, isMine),
    },
  };
}

/**
 * Unresolved threads the user commented on, where since the user's last comment the PR author has replied
 * or someone has @-mentioned the user. Replies from other people alone don't count.
 * @param {any} node
 * @param {string} login
 * @returns {Thread[]}
 */
function threadsAwaitingReply(node, login) {
  const me = login.toLowerCase();
  const prAuthor = node.author?.login?.toLowerCase();
  const escaped = login.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mention = new RegExp(`(?<![\\w@/-])@${escaped}(?![\\w-])`, "i");
  /** @param {any} comment */
  const isMine = (comment) => comment.author?.login?.toLowerCase() === me;
  /** @param {any} comment */
  const awaitsMe = (comment) =>
    (prAuthor !== undefined && comment.author?.login?.toLowerCase() === prAuthor) || mention.test(comment.body ?? "");
  return node.reviewThreads.nodes
    .filter((/** @type {any} */ thread) => !thread.isResolved)
    .map((/** @type {any} */ thread) => {
      /** @type {any[]} */
      const comments = thread.comments.nodes;
      const lastMine = comments.findLastIndex(isMine);
      return { thread, waiting: lastMine === -1 ? [] : comments.slice(lastMine + 1).filter(awaitsMe) };
    })
    .filter((/** @type {{ waiting: any[] }} */ { waiting }) => waiting.length > 0)
    .map((/** @type {{ thread: any, waiting: any[] }} */ { thread, waiting }) => {
      const last = waiting.at(-1);
      return {
        path: thread.path,
        line: thread.line ?? thread.originalLine ?? null,
        lastAuthor: last.author?.login ?? "ghost",
        lastUrl: last.url,
        lastAt: last.createdAt,
      };
    })
    .sort((/** @type {Thread} */ a, /** @type {Thread} */ b) => a.lastAt.localeCompare(b.lastAt));
}

/**
 * @param {string} token
 * @param {Settings} settings
 * @returns {Promise<Dashboard>}
 */
export async function fetchDashboard(token, settings) {
  const queries = buildQueries(settings);
  const [login, reviewNodes, involvedNodes, myNodes] = await Promise.all([
    fetchViewerLogin(token),
    searchPullRequests(token, queries.reviewRequested, 50, REVIEW_FIELDS),
    // Small pages keep the nested threads/comments under GraphQL's node limit.
    searchPullRequests(token, queries.involved, 25, INVOLVED_FIELDS),
    searchPullRequests(token, queries.mine, 50, PR_FIELDS),
  ]);

  // PRs that were never drafts have no ReadyForReviewEvent; they were reviewable from creation.
  const reviewRequested = reviewNodes
    .map((node) => ({ ...toPullRequest(node, login), readyAt: node.timelineItems.nodes[0]?.createdAt ?? node.createdAt }))
    .sort((a, b) => a.readyAt.localeCompare(b.readyAt));

  const awaitingReply = involvedNodes
    .map((node) => ({ ...toPullRequest(node, login), threads: threadsAwaitingReply(node, login) }))
    .filter((pr) => pr.threads.length > 0)
    .sort((a, b) => a.threads[0].lastAt.localeCompare(b.threads[0].lastAt));

  const shown = new Set([...reviewRequested, ...awaitingReply].map((pr) => pr.url));
  const involved = involvedNodes
    .map((node) => toPullRequest(node, login))
    .filter((pr) => !shown.has(pr.url))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const mine = myNodes.map((node) => toPullRequest(node, login)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return { login, fetchedAt: new Date().toISOString(), reviewRequested, awaitingReply, involved, mine };
}

/**
 * @typedef {{ name: string, description: string | null, isPrivate: boolean }} RepoInfo `name` is "owner/name".
 * @typedef {RepoInfo & { prCount: number }} RepoSuggestion
 */

const REPO_FIELDS = "nameWithOwner description isPrivate";

/**
 * @param {any} node
 * @returns {RepoInfo}
 */
function toRepo(node) {
  return { name: node.nameWithOwner, description: node.description ?? null, isPrivate: node.isPrivate };
}

/**
 * Repos of PRs you've been involved in over the last six months, those with the most PRs first.
 * @param {string} token
 * @returns {Promise<RepoSuggestion[]>}
 */
export async function fetchActivityRepos(token) {
  const since = new Date(Date.now() - 182 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  const { search } = await graphql(
    token,
    `query($q: String!) {
      search(query: $q, type: ISSUE, first: 100) {
        nodes { ... on PullRequest { repository { ${REPO_FIELDS} } } }
      }
    }`,
    { q: `is:pr involves:@me updated:>=${since} sort:updated-desc` },
  );
  /** @type {Map<string, RepoSuggestion>} */
  const repos = new Map();
  for (const node of search.nodes) {
    if (node?.repository) {
      const repo = toRepo(node.repository);
      const entry = repos.get(repo.name) ?? { ...repo, prCount: 0 };
      entry.prCount++;
      repos.set(repo.name, entry);
    }
  }
  return [...repos.values()].sort((a, b) => b.prCount - a.prCount || a.name.localeCompare(b.name));
}

/**
 * Your own account, then your organisations.
 * @param {string} token
 * @returns {Promise<string[]>}
 */
export async function fetchOwners(token) {
  const { viewer } = await graphql(token, "query { viewer { login organizations(first: 100) { nodes { login } } } }");
  const orgs = viewer.organizations.nodes.map((/** @type {{ login: string }} */ org) => org.login);
  return [viewer.login, ...orgs.sort((/** @type {string} */ a, /** @type {string} */ b) => a.localeCompare(b))];
}

const MAX_OWNER_REPOS = 1000;

/**
 * Unarchived repos owned by a user or organisation, most recently pushed first.
 * @param {string} token
 * @param {string} owner
 * @returns {Promise<RepoInfo[]>}
 */
export async function fetchOwnerRepos(token, owner) {
  const query = `query($owner: String!, $cursor: String) {
    repositoryOwner(login: $owner) {
      repositories(first: 100, after: $cursor, isArchived: false, ownerAffiliations: OWNER,
                   orderBy: { field: PUSHED_AT, direction: DESC }) {
        pageInfo { hasNextPage endCursor }
        nodes { ${REPO_FIELDS} }
      }
    }
  }`;
  /** @type {RepoInfo[]} */
  const repos = [];
  /** @type {string | null} */
  let cursor = null;
  do {
    const { repositoryOwner } = await graphql(token, query, { owner, cursor });
    if (!repositoryOwner) {
      throw new GitHubError(`Couldn't find the user or organisation ${owner}.`, 200);
    }
    const page = repositoryOwner.repositories;
    repos.push(...page.nodes.map(toRepo));
    cursor = page.pageInfo.hasNextPage && repos.length < MAX_OWNER_REPOS ? page.pageInfo.endCursor : null;
  } while (cursor);
  return repos;
}

/**
 * Searches repo names within `owners`. "owner/partial-name" searches that owner instead, and an exact
 * "owner/name" also finds a repo owned by anyone.
 * @param {string} token
 * @param {string} text
 * @param {string[]} owners
 * @returns {Promise<RepoInfo[]>}
 */
export async function searchRepos(token, text, owners) {
  const [, owner, name] = /^([^/\s]+)\/(\S*)$/.exec(text.trim()) ?? [];
  const terms = owner ? [name, `user:${owner}`] : [text.trim(), ...owners.map((login) => `user:${login}`)];
  const q = [...terms, terms[0] ? "in:name" : "", "archived:false"].filter(Boolean).join(" ");
  const [{ search }, exact] = await Promise.all([
    graphql(
      token,
      `query($q: String!) { search(query: $q, type: REPOSITORY, first: 20) { nodes { ... on Repository { ${REPO_FIELDS} } } } }`,
      { q },
    ),
    owner && name ? fetchRepo(token, owner, name) : null,
  ]);
  const found = search.nodes.filter((/** @type {any} */ node) => node?.nameWithOwner).map(toRepo);
  return exact ? [exact, ...found.filter((/** @type {RepoInfo} */ repo) => repo.name !== exact.name)] : found;
}

/**
 * @param {string} token
 * @param {string} owner
 * @param {string} name
 * @returns {Promise<RepoInfo | null>} null if the repo doesn't exist or the token can't see it.
 */
async function fetchRepo(token, owner, name) {
  try {
    const { repository } = await graphql(
      token,
      `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${REPO_FIELDS} } }`,
      { owner, name },
    );
    return repository ? toRepo(repository) : null;
  } catch (error) {
    if (error instanceof GitHubError && error.status !== 401) {
      return null;
    }
    throw error;
  }
}
