import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { COMMENT_AUTHOR, COMMENT_MARKER } from './comment.js';
import { MERGE_ATTEMPTS, STATUS_CONTEXT } from './github.js';
import { introductionOf, MERGES_OFF, outcomeOf, report, testsOf } from './report.js';

const services = [{ id: 'Forbes', types: ['Privacy Policy'] }];
const refused = (reason, { withinScope = false } = {}) => ({ number: 1, headSha: 'head', eligible: false, withinScope, reason, services: [], files: [] });
const eligible = (state, { failing = [], missing = [], number = 1, ...rest } = {}) => ({ number, headSha: `head${number}`, eligible: true, withinScope: true, services, checks: { state, failing, missing }, ...rest });

// A repository that keeps the comments and statuses the report writes
function fakeGitHub({ failOn } = {}) {
  const comments = [];
  const statuses = [];

  return {
    comments,
    statuses,
    list: async path => comments.filter(({ issue }) => path.includes(`/issues/${issue}/`)),
    get: async () => [],
    post: mock.fn(async (path, data) => {
      if (failOn && path.includes(failOn)) {
        throw new Error('boom');
      }

      if (path.includes('/statuses/')) {
        statuses.push({ sha: path.split('/').at(-1), ...data });
      } else {
        comments.push({ id: comments.length + 1, issue: Number(path.split('/').at(-2)), body: data.body, user: { login: COMMENT_AUTHOR } });
      }
    }),
    patch: async () => {},
  };
}

const options = github => ({ github, runUrl: 'https://example.com/run', pullRequestUrl: number => `https://example.com/pull/${number}`, log: () => {} });

describe('report', () => {
  describe('outcome', () => {
    it('gives the reason of a refusal', () => assert.equal(outcomeOf(refused('a file is too large')), 'Not merged automatically: a file is too large'));
    it('says that a pull request whose tests pass can be merged', () => assert.equal(outcomeOf(eligible('success')), 'Can be merged automatically'));
    it('waits for its tests', () => assert.equal(outcomeOf(eligible('pending')), 'Can be merged automatically, once its tests pass'));
    it('tells that its tests do not pass', () => assert.equal(outcomeOf(eligible('failure')), 'Not merged automatically: its tests do not pass'));
    it('tells when GitHub refused its merge at every attempt', () => assert.match(outcomeOf(eligible('success', { mergeFailures: MERGE_ATTEMPTS })), /^Not merged automatically: GitHub refused to merge it/));
    it('does not promise a merge when automatic merges are off', () => assert.equal(outcomeOf(eligible('success'), { mergesEnabled: false }), MERGES_OFF));
  });

  describe('tests', () => {
    it('names the failing tests with a link', () => assert.equal(testsOf(eligible('failure', { failing: [{ name: 'lint', url: 'https://example.com/lint' }] })), 'Failed: [lint](https://example.com/lint)'));
    it('names the required tests that are not there yet', () => assert.equal(testsOf(eligible('pending', { missing: ['validate_schema'] })), 'Waiting for: validate_schema'));
    it('says nothing of the tests of a refused pull request', () => assert.equal(testsOf(refused('a file is too large')), ''));
  });

  describe('introduction', () => {
    it('says when there is no open pull request', () => assert.equal(introductionOf([]), 'This run found no open pull request.'));
    it('counts those that can be merged', () => assert.match(introductionOf([ eligible('success'), refused('a file is too large') ]), /: 1 can be merged automatically, 1 is left as it is\./));
    it('does not count a pull request whose merge was given up', () => assert.match(introductionOf([eligible('success', { mergeFailures: MERGE_ATTEMPTS })]), /none can be merged automatically/));
    it('says that nothing is merged when automatic merges are off', () => assert.match(introductionOf([eligible('success')], { mergesEnabled: false }), /automatic merges are off in this collection/));
  });

  describe('comments and statuses', () => {
    it('comments every pull request it tells something to, and sets a status on those within scope', async () => {
      const github = fakeGitHub();
      const decisions = [ eligible('success', { number: 1 }), { ...refused('the pull request adds a new service'), number: 2 }, { ...refused('a file is too large', { withinScope: true }), number: 3, headSha: 'head3' } ];

      const { complete, summary } = await report(decisions, options(github));

      assert.equal(complete, true);
      assert.equal(github.comments.length, 3);
      assert.ok(github.comments.every(({ body }) => body.startsWith(COMMENT_MARKER)));
      assert.deepEqual(github.statuses.map(({ sha, state, context }) => [ sha, state, context ]), [ [ 'head1', 'success', STATUS_CONTEXT ], [ 'head3', 'failure', STATUS_CONTEXT ] ]);
      assert.match(summary, /\| \[#1\]\(https:\/\/example\.com\/pull\/1\) \| Met \| Passed \| Merged by this run, unless it reaches its limit \|/);
    });

    it('leads the status of a failing pull request to its failing test', async () => {
      const github = fakeGitHub();

      await report([eligible('failure', { failing: [{ name: 'lint', url: 'https://example.com/lint' }] })], options(github));

      assert.equal(github.statuses[0].target_url, 'https://example.com/lint');
    });

    it('fails the status of a pull request whose merge was given up, and leaves it to a maintainer', async () => {
      const github = fakeGitHub();

      const { summary } = await report([eligible('success', { mergeFailures: MERGE_ATTEMPTS })], options(github));

      assert.equal(github.statuses[0].state, 'failure');
      assert.match(github.comments[0].body, /It needs a review by a maintainer/);
      assert.match(summary, /A maintainer reviews it \|$/m);
    });

    it('promises no merge when automatic merges are off', async () => {
      const github = fakeGitHub();

      await report([eligible('success')], { ...options(github), mergesEnabled: false });

      assert.match(github.comments[0].body, /Automatic merges are off in this collection, though: it needs a review by a maintainer\./);
      assert.doesNotMatch(github.comments[0].body, /will be merged/);
      assert.equal(github.statuses[0].description, MERGES_OFF.slice(0, 140));
    });

    it('goes on with the other pull requests when one cannot be commented, and tells it', async () => {
      const github = fakeGitHub({ failOn: '/issues/1/' });
      const { complete } = await report([ eligible('success', { number: 1 }), eligible('success', { number: 2 }) ], options(github));

      assert.equal(complete, false);
      assert.equal(github.comments.length, 1);
      assert.equal(github.statuses.length, 2);
    });
  });
});
