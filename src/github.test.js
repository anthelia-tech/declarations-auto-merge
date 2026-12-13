import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import { checksOf, createGitHub, isPassingRefusal, MERGE_ATTEMPTS, ownApproval, requiredChecksFrom, REVIEW_MARKER, setStatus, STATUS_CONTEXT } from './github.js';

const github = createGitHub({ token: 'token', repository: 'owner/repository' });

function answerWith(...responses) {
  const queue = [...responses];

  return mock.method(globalThis, 'fetch', async () => new Response(...queue.shift()));
}

describe('github', () => {
  afterEach(() => mock.restoreAll());

  describe('requests', () => {
    it('does not send a POST again after a server error, since it may have been applied', async () => {
      const fetch = answerWith([ 'bad gateway', { status: 502 } ], [ '{}', { status: 200 } ]);

      await assert.rejects(github.post('/repos/{repository}/pulls/1/reviews', { event: 'APPROVE' }), { status: 502 });
      assert.equal(fetch.mock.callCount(), 1);
    });
  });

  describe('statuses', () => {
    const status = { state: 'failure', description: 'a declaration changes while its history file does not', targetUrl: 'https://github.com/owner/repository/actions/runs/2' };

    function fakeGitHub(statuses) {
      return { get: mock.fn(async () => statuses), post: mock.fn(async () => ({})) };
    }

    it('posts a status that differs from the last one', async () => {
      const fake = fakeGitHub([{ context: STATUS_CONTEXT, state: 'pending', description: 'waiting for validation' }]);

      await setStatus(fake, 'sha', status);

      assert.deepEqual(fake.post.mock.calls[0].arguments, [ '/repos/{repository}/statuses/sha', { context: STATUS_CONTEXT, state: 'failure', description: status.description, target_url: status.targetUrl }]);
    });

    // GitHub refuses more than 1000 statuses per commit and context, which hourly runs reach in about 42 days
    it('does not post again the last status', async () => {
      const fake = fakeGitHub([{ context: STATUS_CONTEXT, state: 'failure', description: status.description }]);

      await setStatus(fake, 'sha', status);

      assert.equal(fake.post.mock.callCount(), 0);
    });

    it('only compares with the statuses of its own context', async () => {
      const fake = fakeGitHub([{ context: 'other', state: 'failure', description: status.description }]);

      await setStatus(fake, 'sha', status);

      assert.equal(fake.post.mock.callCount(), 1);
    });
  });

  describe('tests of the collection', () => {
    const run = (name, status, conclusion = null) => ({ name, status, conclusion, html_url: `https://example.com/${name}` });
    const status = (context, state) => ({ context, state, target_url: `https://example.com/${context}` });

    function fakeGitHub({ runs = [], statuses = [] }) {
      return { list: mock.fn(async (path, pick) => pick({ check_runs: runs })), get: mock.fn(async () => ({ statuses })) };
    }

    it('passes when every test is finished and passed, skipped or neutral', async () => {
      const checks = await checksOf(fakeGitHub({ runs: [ run('lint', 'completed', 'success'), run('optional', 'completed', 'skipped'), run('info', 'completed', 'neutral') ], statuses: [status('external', 'success')] }), 'sha');

      assert.deepEqual(checks, { state: 'success', failing: [], missing: [] });
    });

    it('fails when a test fails, and tells which one with the address of its details', async () => {
      const checks = await checksOf(fakeGitHub({ runs: [ run('lint', 'completed', 'success'), run('validate_modified_declarations', 'completed', 'failure') ] }), 'sha');

      assert.deepEqual(checks, { state: 'failure', failing: [{ name: 'validate_modified_declarations', url: 'https://example.com/validate_modified_declarations' }], missing: [] });
    });

    it('counts a cancelled or timed out test as failing', async () => {
      assert.equal((await checksOf(fakeGitHub({ runs: [run('lint', 'completed', 'cancelled')] }), 'sha')).state, 'failure');
      assert.equal((await checksOf(fakeGitHub({ runs: [run('lint', 'completed', 'timed_out')] }), 'sha')).state, 'failure');
    });

    it('waits for a test that is not finished', async () => {
      assert.equal((await checksOf(fakeGitHub({ runs: [ run('lint', 'completed', 'success'), run('validate_modified_declarations', 'in_progress') ] }), 'sha')).state, 'pending');
      assert.equal((await checksOf(fakeGitHub({ statuses: [status('external', 'pending')] }), 'sha')).state, 'pending');
    });

    // The workflows of a pull request from a fork may be waiting for the approval of a maintainer
    it('does not take a commit without any test for a commit whose tests pass', async () => {
      assert.equal((await checksOf(fakeGitHub({}), 'sha')).state, 'pending');
    });

    it('ignores its own status and the one of its former versions, which are not tests', async () => {
      const checks = await checksOf(fakeGitHub({ runs: [run('lint', 'completed', 'success')], statuses: [ status(STATUS_CONTEXT, 'failure'), status('auto-merge', 'failure') ] }), 'sha');

      assert.equal(checks.state, 'success');
    });

    describe('required tests', () => {
      const required = [ 'validate_schema', 'validate_modified_declarations' ];

      it('passes when every required test is there and passed', async () => {
        const checks = await checksOf(fakeGitHub({ runs: [ run('validate_schema', 'completed', 'success'), run('validate_modified_declarations', 'completed', 'success') ] }), 'sha', { required });

        assert.deepEqual(checks, { state: 'success', failing: [], missing: [] });
      });

      // The workflows of a fork wait for the approval of a maintainer, while an application that needs none may already have passed
      it('waits for a required test that is not on the commit, even when the others pass', async () => {
        const checks = await checksOf(fakeGitHub({ runs: [ run('validate_schema', 'completed', 'success'), run('other-app', 'completed', 'success') ] }), 'sha', { required });

        assert.deepEqual(checks, { state: 'pending', failing: [], missing: ['validate_modified_declarations'] });
      });

      it('accepts a required test given as the status of another service', async () => {
        const checks = await checksOf(fakeGitHub({ runs: [run('validate_schema', 'completed', 'success')], statuses: [status('validate_modified_declarations', 'success')] }), 'sha', { required });

        assert.equal(checks.state, 'success');
      });

      it('still fails on a failing test, required or not', async () => {
        const checks = await checksOf(fakeGitHub({ runs: [run('lint', 'completed', 'failure')] }), 'sha', { required });

        assert.equal(checks.state, 'failure');
      });
    });

    it('reads the names of the required tests, one per line or separated by commas', () => {
      assert.deepEqual(requiredChecksFrom('validate_schema, validate_modified_declarations\n\n lint \n'), [ 'validate_schema', 'validate_modified_declarations', 'lint' ]);
      assert.deepEqual(requiredChecksFrom(''), []);
      assert.deepEqual(requiredChecksFrom(undefined), []);
    });
  });

  describe('approvals of the merging application', () => {
    const own = { login: 'anthelia-declarations-auto-merge[bot]', sha: 'head' };
    const review = (state, { login = own.login, sha = own.sha, type = 'Bot', body = `${REVIEW_MARKER}\nApproved automatically` } = {}) => ({ id: state, state, user: { login, type }, commit_id: sha, body });
    const dismissed = count => Array.from({ length: count }, () => review('DISMISSED'));

    it('finds no approval on a commit never approved', () => {
      assert.deepEqual(ownApproval([], own), { failures: 0, failedBefore: false, approval: undefined });
    });

    it('reuses an approval that is still there, so as not to approve twice', () => {
      assert.deepEqual(ownApproval([review('APPROVED')], own), { failures: 0, failedBefore: false, approval: review('APPROVED') });
    });

    // A refusal may be passing, such as a merge tried just after another one moved main
    it('tries again a commit whose merge failed fewer times than the attempts allowed', () => {
      assert.deepEqual(ownApproval(dismissed(MERGE_ATTEMPTS - 1), own), { failures: MERGE_ATTEMPTS - 1, failedBefore: false, approval: undefined });
    });

    it('gives up on a commit whose merge failed at every attempt', () => {
      assert.equal(ownApproval(dismissed(MERGE_ATTEMPTS), own).failedBefore, true);
    });

    it('ignores the reviews of others and those of other commits', () => {
      assert.equal(ownApproval([ ...dismissed(MERGE_ATTEMPTS).map(item => ({ ...item, user: { login: 'maintainer', type: 'User' } })), ...dismissed(MERGE_ATTEMPTS).map(item => ({ ...item, commit_id: 'previous' })) ], own).failures, 0);
    });

    // The evaluation does not know the name of the application, which only the merge job gets with its key
    describe('without the login of the application', () => {
      it('counts the dismissed approvals of a bot that start with the marker', () => {
        assert.equal(ownApproval(dismissed(2), { sha: own.sha }).failures, 2);
      });

      it('ignores the same marker in the review of a person', () => {
        assert.equal(ownApproval([review('DISMISSED', { login: 'someone', type: 'User' })], { sha: own.sha }).failures, 0);
      });

      it('ignores the reviews of another bot without the marker', () => {
        assert.equal(ownApproval([review('DISMISSED', { login: 'other[bot]', body: '' })], { sha: own.sha }).failures, 0);
      });
    });
  });

  describe('refusals of a merge', () => {
    it('takes a refusal of a merge that GitHub cannot do yet for a passing one', () => {
      assert.equal(isPassingRefusal(Object.assign(new Error('Base branch was modified'), { status: 405 })), true);
      assert.equal(isPassingRefusal(Object.assign(new Error('Head branch was modified'), { status: 409 })), true);
    });

    it('takes any other error for a lasting one', () => {
      assert.equal(isPassingRefusal(Object.assign(new Error('Forbidden'), { status: 403 })), false);
      assert.equal(isPassingRefusal(new Error('network')), false);
    });
  });
});
