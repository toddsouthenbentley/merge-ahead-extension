// @ts-check

const REPOS = ["iTwin/studio", "iTwin/studio-apps"];
const EXCLUDED_AUTHORS = ["app/dependabot", "app/github-actions"];

const repoFilter = REPOS.map((repo) => `repo:${repo}`).join(" ");
const authorFilter = EXCLUDED_AUTHORS.map((author) => `-author:${author}`).join(" ");

export const REVIEW_REQUESTED_QUERY = `${repoFilter} is:pr is:open -is:draft user-review-requested:@me ${authorFilter}`;
export const INVOLVED_QUERY = `${repoFilter} is:pr is:open -is:draft involves:@me -author:@me ${authorFilter}`;
export const MY_PRS_QUERY = `${repoFilter} is:pr is:open -is:draft author:@me`;

export const REFRESH_MINUTES = 5;
