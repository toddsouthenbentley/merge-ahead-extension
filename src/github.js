// @ts-check
import { INVOLVED_QUERY, MY_PRS_QUERY, REVIEW_REQUESTED_QUERY } from "./config.js";

/**
 * @typedef {{ repo: string, number: number, title: string, url: string, author: string, createdAt: string, updatedAt: string }} PullRequest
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

const PR_FIELDS = "number title url createdAt updatedAt author { login } repository { name }";

const REVIEW_FIELDS = `${PR_FIELDS}
  timelineItems(itemTypes: READY_FOR_REVIEW_EVENT, last: 1) {
    nodes { ... on ReadyForReviewEvent { createdAt } }
  }`;

const INVOLVED_FIELDS = `${PR_FIELDS}
  reviewThreads(first: 100) {
    nodes {
      isResolved path line originalLine
      comments(last: 100) { nodes { author { login } url createdAt } }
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

/**
 * @param {any} node
 * @returns {PullRequest}
 */
function toPullRequest(node) {
  return {
    repo: node.repository.name,
    number: node.number,
    title: node.title,
    url: node.url,
    author: node.author?.login ?? "ghost",
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
  };
}

/**
 * Unresolved threads the user commented on, where someone else has the last word.
 * @param {any} node
 * @param {string} login
 * @returns {Thread[]}
 */
function threadsAwaitingReply(node, login) {
  const me = login.toLowerCase();
  /** @param {any} comment */
  const isMine = (comment) => comment.author?.login?.toLowerCase() === me;
  return node.reviewThreads.nodes
    .filter((/** @type {any} */ thread) => !thread.isResolved)
    .map((/** @type {any} */ thread) => ({ thread, comments: thread.comments.nodes }))
    .filter((/** @type {{ comments: any[] }} */ { comments }) => comments.some(isMine) && !isMine(comments.at(-1)))
    .map((/** @type {{ thread: any, comments: any[] }} */ { thread, comments }) => {
      const last = comments.at(-1);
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
 * @returns {Promise<Dashboard>}
 */
export async function fetchDashboard(token) {
  const [login, reviewNodes, involvedNodes, myNodes] = await Promise.all([
    fetchViewerLogin(token),
    searchPullRequests(token, REVIEW_REQUESTED_QUERY, 50, REVIEW_FIELDS),
    // Small pages keep the nested threads/comments under GraphQL's node limit.
    searchPullRequests(token, INVOLVED_QUERY, 25, INVOLVED_FIELDS),
    searchPullRequests(token, MY_PRS_QUERY, 50, PR_FIELDS),
  ]);

  // PRs that were never drafts have no ReadyForReviewEvent; they were reviewable from creation.
  const reviewRequested = reviewNodes
    .map((node) => ({ ...toPullRequest(node), readyAt: node.timelineItems.nodes[0]?.createdAt ?? node.createdAt }))
    .sort((a, b) => a.readyAt.localeCompare(b.readyAt));

  const awaitingReply = involvedNodes
    .map((node) => ({ ...toPullRequest(node), threads: threadsAwaitingReply(node, login) }))
    .filter((pr) => pr.threads.length > 0)
    .sort((a, b) => a.threads[0].lastAt.localeCompare(b.threads[0].lastAt));

  const shown = new Set([...reviewRequested, ...awaitingReply].map((pr) => pr.url));
  const involved = involvedNodes
    .map(toPullRequest)
    .filter((pr) => !shown.has(pr.url))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const mine = myNodes.map(toPullRequest).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return { login, fetchedAt: new Date().toISOString(), reviewRequested, awaitingReply, involved, mine };
}
