import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MERGE_ATTEMPTS, REVIEW_MARKER } from './github.js';
import { isAbout, MERGE_TRIES, MERGED_LABEL, mergeAll, notPassingOutcome, summaryOf } from './merge.js';

const LOGIN = 'app[bot]';
const files = [{ path: 'declarations/Forbes.json', sha: 'blob' }];
const decision = (number, { state = 'success', ...rest } = {}) => ({ number, headSha: `head${number}`, eligible: true, withinScope: true, services: [{ id: 'Forbes', types: ['Privacy Policy'] }], files, checks: { state, failing: [], missing: [] }, ...rest });
const refusal = (status, message = 'refused') => Object.assign(new Error(message), { status });

// A repository on GitHub, as the workflow and the App see it.
// merges: what the merge endpoint does at each call, an error to throw or nothing to merge
function fakeRepository({ reviews = {}, merges = [], tests = [{ name: 'validate', status: 'completed', conclusion: 'success' }], closingIssues = [], open = {} } = {}) {
  const state = { reviews: JSON.parse(JSON.stringify(reviews)), merged: new Set(), comments: [], statuses: [], labels: [], closed: [], approvals: [], mergeCalls: 0, dismissals: [] };
  const mergeQueue = [...merges];

  const reader = {
    async get(path) {
      const pull = path.match(/\/pulls\/(\d+)$/);

      if (pull) {
        const number = Number(pull[1]);

        return { number, state: open[number] === false ? 'closed' : 'open', merged: state.merged.has(number), head: { sha: `head${number}` } };
      }

      if (path.includes('/status')) {
        return path.includes('/statuses') ? [] : { statuses: [] };
      }

      throw new Error(`unexpected GET ${path}`);
    },
    async list(path, pick = data => data) {
      if (path.includes('/check-runs')) {
        return pick({ check_runs: tests });
      }

      if (path.includes('/reviews')) {
        return state.reviews[Number(path.match(/pulls\/(\d+)/)[1])] ?? [];
      }

      if (path.includes('/comments')) {
        return state.comments.filter(({ issue }) => path.includes(`/issues/${issue}/`));
      }

      throw new Error(`unexpected list ${path}`);
    },
    async post(path, body) {
      if (path.endsWith('/graphql')) {
        return { data: { repository: { pullRequest: { closingIssuesReferences: { nodes: closingIssues } } } } };
      }

      if (path.includes('/statuses/')) {
        state.statuses.push(body);

        return {};
      }

      state.comments.push({ id: state.comments.length + 1, issue: Number(path.split('/').at(-2)), body: body.body, user: { login: 'github-actions[bot]' } });

      return {};
    },
    async patch(path, body) {
      if (path.includes('/issues/comments/')) {
        state.comments.find(({ id }) => id === Number(path.split('/').at(-1))).body = body.body;
      } else {
        state.closed.push(Number(path.split('/').at(-1)));
      }
    },
  };

  const merger = {
    async post(path, body) {
      const number = Number(path.match(/(?:pulls|issues)\/(\d+)/)[1]);

      if (path.endsWith('/labels')) {
        state.labels.push([ number, ...body.labels ]);

        return {};
      }

      const review = { id: `review${number}-${state.approvals.length}`, state: 'APPROVED', commit_id: body.commit_id, body: body.body, user: { login: LOGIN, type: 'Bot' } };

      state.approvals.push(review);
      (state.reviews[number] ??= []).push(review);

      return review;
    },
    async put(path) {
      const number = Number(path.match(/pulls\/(\d+)/)[1]);

      if (path.endsWith('/dismissals')) {
        const review = state.reviews[number].find(({ id }) => id === path.split('/').at(-2));

        review.state = 'DISMISSED';
        state.dismissals.push(review.id);

        return {};
      }

      state.mergeCalls++;
      const outcome = mergeQueue.shift();

      if (outcome instanceof Error) {
        throw outcome;
      }

      state.merged.add(number);

      return { merged: true };
    },
  };

  return { state, reader, merger };
}

function run(decisions, repository, options = {}) {
  return mergeAll(decisions, {
    reader: repository.reader,
    merger: repository.merger,
    reevaluate: pullRequest => ({ eligible: true, headSha: pullRequest.head.sha, files, reason: 'eligible' }),
    limit: 2,
    login: LOGIN,
    repository: 'owner/collection',
    runUrl: 'https://example.com/run',
    pause: async () => {},
    log: () => {},
    ...options,
  });
}

const dismissedApprovals = (number, count) => Array.from({ length: count }, (item, index) => ({ id: `old${index}`, state: 'DISMISSED', commit_id: `head${number}`, body: `${REVIEW_MARKER}\nApproved automatically`, user: { login: LOGIN, type: 'Bot' } }));

describe('merge', () => {
  it('approves, merges, labels and comments a pull request whose tests pass', async () => {
    const repository = fakeRepository();
    const { merged, outcomes } = await run([decision(1)], repository);

    assert.equal(merged, 1);
    assert.deepEqual(outcomes, [{ number: 1, outcome: 'Merged', known: false }]);
    assert.ok(repository.state.approvals[0].body.startsWith(REVIEW_MARKER));
    assert.deepEqual(repository.state.labels, [[ 1, MERGED_LABEL ]]);
    assert.match(repository.state.comments[0].body, /It was merged automatically/);
  });

  it('merges no more than the limit', async () => {
    const repository = fakeRepository();
    const { merged, outcomes } = await run([ decision(1), decision(2), decision(3) ], repository);

    assert.equal(merged, 2);
    assert.match(outcomes[2].outcome, /reached its limit of 2 merges/);
  });

  it('leaves the pull requests whose tests do not pass yet, which the evaluation already tells', async () => {
    const repository = fakeRepository();
    const { merged, outcomes } = await run([ decision(1, { state: 'pending' }), decision(2, { state: 'failure' }) ], repository);

    assert.equal(merged, 0);
    assert.ok(outcomes.every(({ known }) => known));
  });

  it('names the required tests that are not on the pull request, instead of calling them running', async () => {
    const repository = fakeRepository();
    const { merged, outcomes } = await run([decision(1, { checks: { state: 'pending', failing: [], missing: ['validate_shema'] } })], repository);

    assert.equal(merged, 0);
    assert.equal(outcomes[0].outcome, 'Not merged yet: waiting for validate_shema, which is not on the pull request, a later run merges it once it passes');
  });

  it('does not merge a pull request that changed since it was evaluated', async () => {
    const repository = fakeRepository();
    const { merged, outcomes } = await run([decision(1)], repository, { reevaluate: () => ({ eligible: false, reason: 'a file is too large', files: [] }) });

    assert.equal(merged, 0);
    assert.match(outcomes[0].outcome, /It changed since it was evaluated \(a file is too large\)/);
  });

  it('does not merge a pull request whose required test is no longer there', async () => {
    const repository = fakeRepository();
    const { merged } = await run([decision(1)], repository, { required: ['validate_schema'] });

    assert.equal(merged, 0);
  });

  it('merges nothing in a dry run', async () => {
    const repository = fakeRepository();
    const { merged, outcomes } = await run([decision(1)], repository, { dryRun: true });

    assert.equal(merged, 1);
    assert.equal(repository.state.mergeCalls, 0);
    assert.match(outcomes[0].outcome, /^Would be merged as "Update Forbes \(#1\)"/);
  });

  describe('refusals', () => {
    it('tries again within the run a merge that GitHub cannot do yet', async () => {
      const repository = fakeRepository({ merges: [refusal(405, 'Base branch was modified')] });
      const { merged } = await run([decision(1)], repository);

      assert.equal(merged, 1);
      assert.equal(repository.state.mergeCalls, 2);
      assert.equal(repository.state.dismissals.length, 0);
    });

    it('dismisses its approval and leaves the next run to try again when the refusal lasts the run', async () => {
      const repository = fakeRepository({ merges: Array.from({ length: MERGE_TRIES }, () => refusal(405)) });
      const { merged, outcomes } = await run([decision(1)], repository);

      assert.equal(merged, 0);
      assert.equal(repository.state.mergeCalls, MERGE_TRIES);
      assert.equal(repository.state.dismissals.length, 1);
      assert.match(outcomes[0].outcome, new RegExp(`attempt 1 of ${MERGE_ATTEMPTS}, the next run tries again`));
      assert.equal(repository.state.comments.length, 0);
    });

    it('does not try again within the run a lasting refusal', async () => {
      const repository = fakeRepository({ merges: [refusal(403)] });

      await run([decision(1)], repository);

      assert.equal(repository.state.mergeCalls, 1);
    });

    it('gives up at the last attempt, and tells it on the pull request', async () => {
      const repository = fakeRepository({ reviews: { 1: dismissedApprovals(1, MERGE_ATTEMPTS - 1) }, merges: [refusal(403)] });
      const { outcomes } = await run([decision(1)], repository);

      assert.match(outcomes[0].outcome, /a maintainer reviews it/);
      assert.match(repository.state.comments[0].body, new RegExp(`GitHub refused to merge it ${MERGE_ATTEMPTS} times`));
      assert.equal(repository.state.statuses[0].state, 'failure');
    });

    it('does not try a commit whose merge already failed at every attempt', async () => {
      const repository = fakeRepository({ reviews: { 1: dismissedApprovals(1, MERGE_ATTEMPTS) } });
      const { merged } = await run([decision(1)], repository);

      assert.equal(merged, 0);
      assert.equal(repository.state.mergeCalls, 0);
    });

    it('takes a merge whose answer was lost for a merge', async () => {
      const repository = fakeRepository({ merges: [refusal(502)] });

      repository.merger.put = async path => {
        repository.state.merged.add(Number(path.match(/pulls\/(\d+)/)[1]));
        throw refusal(502);
      };

      const { merged } = await run([decision(1)], repository);

      assert.equal(merged, 1);
      assert.equal(repository.state.dismissals.length, 0);
    });
  });

  describe('linked issues', () => {
    it('closes the open issues of the collection that the pull request fixes', async () => {
      const repository = fakeRepository({ closingIssues: [ { number: 7, state: 'OPEN', title: 'Fix Forbes - Privacy Policy', repository: { nameWithOwner: 'owner/collection' } }, { number: 8, state: 'CLOSED', title: 'Fix Forbes - Imprint', repository: { nameWithOwner: 'owner/collection' } }, { number: 9, state: 'OPEN', title: 'Fix Forbes - Privacy Policy', repository: { nameWithOwner: 'other/repository' } } ] });

      await run([decision(1)], repository);

      assert.deepEqual(repository.state.closed, [7]);
    });

    // The description of the pull request, which nobody reviewed, could otherwise close any issue of the collection
    it('leaves open an issue whose title names none of the services of the pull request', async () => {
      const repository = fakeRepository({ closingIssues: [ { number: 7, state: 'OPEN', title: 'Fix Forbes - Privacy Policy', repository: { nameWithOwner: 'owner/collection' } }, { number: 10, state: 'OPEN', title: 'Track the Terms of Service of Example', repository: { nameWithOwner: 'owner/collection' } } ] });

      await run([decision(1)], repository);

      assert.deepEqual(repository.state.closed, [7]);
    });

    it('recognizes a service by its name as well as by its identifier', () => {
      assert.equal(isAbout({ title: 'Fix Forbes Media - Imprint' }, [{ id: 'Forbes_Media', name: 'Forbes Media' }]), true);
      assert.equal(isAbout({ title: 'Fix Forbes_Media - Imprint' }, [{ id: 'Forbes_Media', name: 'Forbes Media' }]), true);
      assert.equal(isAbout({ title: 'Fix Example - Imprint' }, [{ id: 'Forbes_Media', name: 'Forbes Media' }]), false);
    });
  });

  describe('summary', () => {
    const link = number => `#${number}`;

    it('lists what was merged and why the others were not', () => {
      const text = summaryOf({ outcomes: [ { number: 1, outcome: 'Merged', known: false }, { number: 2, outcome: 'It changed since it was evaluated (x)', known: false }, { number: 3, outcome: 'Not merged: its tests do not pass', known: true } ] }, { pullRequestLink: link });

      assert.match(text, /This run merged 1 pull request: #1\./);
      assert.match(text, /\| #2 \| It changed since it was evaluated \(x\) \|/);
      assert.doesNotMatch(text, /#3/);
    });

    it('says when nothing was merged', () => {
      assert.match(summaryOf({ outcomes: [] }, { pullRequestLink: link }), /This run merged no pull request\./);
    });
  });
});

describe('notPassingOutcome', () => {
  it('tells that the tests do not pass', () => assert.equal(notPassingOutcome({ state: 'failure', failing: [{ name: 'lint' }], missing: [] }), 'Not merged: its tests do not pass'));

  it('tells that the tests are running', () => assert.equal(notPassingOutcome({ state: 'pending', failing: [], missing: [] }), 'Not merged yet: its tests are running, a later run merges it once they pass'));

  it('names several missing tests', () => assert.match(notPassingOutcome({ state: 'pending', failing: [], missing: [ 'lint', 'absent_check' ] }), /waiting for lint, absent_check, .* once they pass$/));
});
