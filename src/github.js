const API = 'https://api.github.com';
const ATTEMPTS = 3;

// Not "auto-merge", which reads like the auto-merge feature of GitHub
export const STATUS_CONTEXT = 'automatic merge';
// Posted by earlier versions of this workflow, which is not a test of the pull request
const FORMER_STATUS_CONTEXTS = ['auto-merge'];
const PASSING_CONCLUSIONS = [ 'success', 'neutral', 'skipped' ];

export function createGitHub({ token, repository }) {
  async function request(method, path, body, attempt = 1) {
    const response = await fetch(path.startsWith('http') ? path : `${API}${path.replace('{repository}', repository)}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    });

    // GitHub now and then answers with a server error to a request that succeeds when sent again. A POST is not sent again: it may have been applied despite the error, and would then be applied twice, such as two approvals
    if (response.status >= 500 && attempt < ATTEMPTS && method !== 'POST') {
      await new Promise(resolve => { setTimeout(resolve, attempt * 3000); });

      return request(method, path, body, attempt + 1);
    }

    if (!response.ok) {
      const error = new Error(`${method} ${path}: ${response.status} ${(await response.text()).slice(0, 300)}`);

      error.status = response.status;
      throw error;
    }

    return { data: response.status === 204 ? null : await response.json(), next: response.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1] };
  }

  return {
    get: async path => (await request('GET', path)).data,
    post: async (path, body) => (await request('POST', path, body)).data,
    put: async (path, body) => (await request('PUT', path, body)).data,
    patch: async (path, body) => (await request('PATCH', path, body)).data,
    async list(path, pick = data => data) {
      const items = [];

      for (let url = path; url;) {
        const { data, next } = await request('GET', url);

        items.push(...pick(data));
        url = next;
      }

      return items;
    },
  };
}

// GitHub refuses more than 1000 statuses per commit and context: a status equal to the last one is not posted again
export async function setStatus(github, sha, { state, description, targetUrl }) {
  const statuses = await github.get(`/repos/{repository}/commits/${sha}/statuses?per_page=100`);
  const lastStatus = statuses.find(status => status.context === STATUS_CONTEXT);

  if (lastStatus?.state === state && lastStatus.description === description) {
    return;
  }

  await github.post(`/repos/{repository}/statuses/${sha}`, { context: STATUS_CONTEXT, state, description, target_url: targetUrl });
}

// Starts the body of the approvals of the merging application, so that a job that does not know its name can still find them
export const REVIEW_MARKER = '<!-- auto-merge -->';
// A refusal of GitHub may be passing, such as a merge tried while main has just moved: a commit is tried again by later runs, up to this number of times, before it is left to a maintainer
export const MERGE_ATTEMPTS = 3;

// The merge job dismisses its approval when a merge fails: each dismissed approval of a commit is a failed attempt to merge it. With the login of the application, its reviews are found by their author; without, by their marker
export function ownApproval(reviews, { login, sha }) {
  const isOwn = ({ user, body }) => (login ? user?.login === login : user?.type === 'Bot' && Boolean(body?.startsWith(REVIEW_MARKER)));
  const ownReviews = reviews.filter(review => review.commit_id === sha && isOwn(review));
  const failures = ownReviews.filter(({ state }) => state === 'DISMISSED').length;

  return { failures, failedBefore: failures >= MERGE_ATTEMPTS, approval: ownReviews.find(({ state }) => state === 'APPROVED') };
}

// GitHub answers 405 or 409 to a merge it cannot do yet, such as one tried while it computes again whether the pull request can be merged after main moved
export function isPassingRefusal(error) {
  return [ 405, 409 ].includes(error?.status);
}

// The names of the tests that must be on a commit, one per line or separated by commas, as the required-checks input gives them
export function requiredChecksFrom(text = '') {
  return text.split(/[\n,]/).map(name => name.trim()).filter(Boolean);
}

// The tests of the collection on a commit: the check runs of its workflows and the statuses of other services, except the one of this workflow. They decide, as they decide the merge of any pull request, whether the declarations can be fetched and read
// A required test that is not on the commit yet keeps it pending: without it, any other test that passes, while the required ones wait for the approval of a maintainer, would be taken for a success
export async function checksOf(github, sha, { required = [] } = {}) {
  const runs = await github.list(`/repos/{repository}/commits/${sha}/check-runs?per_page=100`, data => data.check_runs);
  const { statuses } = await github.get(`/repos/{repository}/commits/${sha}/status?per_page=100`);
  const checks = [
    ...runs.map(run => ({ name: run.name, done: run.status === 'completed', passed: PASSING_CONCLUSIONS.includes(run.conclusion), url: run.html_url })),
    ...statuses.filter(({ context }) => context !== STATUS_CONTEXT && !FORMER_STATUS_CONTEXTS.includes(context)).map(status => ({ name: status.context, done: status.state !== 'pending', passed: status.state === 'success', url: status.target_url })),
  ];
  const failing = checks.filter(({ done, passed }) => done && !passed).map(({ name, url }) => ({ name, url }));
  const missing = required.filter(name => !checks.some(check => check.name === name));

  // No check at all is not a success: the workflows of a pull request from a fork may be waiting for the approval of a maintainer
  const state = failing.length ? 'failure' : !checks.length || missing.length || checks.some(({ done }) => !done) ? 'pending' : 'success';

  return { state, failing, missing };
}
