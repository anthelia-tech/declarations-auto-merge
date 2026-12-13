import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it, mock } from 'node:test';

import { COMMENT_AUTHOR, COMMENT_MARKER, commentFor, mergedComment, mergeGivenUp, nextStepOf, setComment } from './comment.js';
import { MERGE_ATTEMPTS } from './github.js';

const refused = reason => ({ number: 1, eligible: false, reason });
const eligible = (state, failing = []) => ({ number: 1, eligible: true, withinScope: true, checks: { state, failing } });
const commentOn = decision => commentFor(decision, {});

describe('comment', () => {
  describe('content', () => {
    it('explains a refusal the contributor can fix', () => {
      const text = commentOn(refused('a changed file has also changed on main since the pull request branched off: rebase it'));

      assert.ok(text.startsWith(COMMENT_MARKER));
      assert.match(text, /Thank you for this contribution! It cannot be merged automatically yet, because a changed file has also changed on main since the pull request branched off: rebase it\./);
      assert.match(text, /Once you update the pull request, it will be checked again at the next run of the automatic merge/);
    });

    it('says that a maintainer reviews a pull request outside what merges on its own', () => {
      const text = commentOn(refused('the pull request changes something else than JSON files in the declarations directory'));

      assert.match(text, /It cannot be merged automatically, because it changes something else than JSON files in the declarations directory: only changes that meet the criteria for an automatic merge are merged without a review\./);
      assert.match(text, /It needs a review by a maintainer\./);
      assert.doesNotMatch(text, /will review/);
      assert.doesNotMatch(text, /checked again/);
    });

    for (const reason of [
      'the pull request adds a new service',
      'the pull request adds or removes terms types',
      'the pull request changes more than the terms of a service, such as its name',
      'the pull request changes more than the selectors of a document or its address on the same website',
    ]) {
      it(`leaves to a maintainer a pull request that ${reason.replace('the pull request ', '')}`, () => {
        assert.match(commentOn(refused(reason)), /It needs a review by a maintainer\./);
      });
    }

    it('sends to a maintainer a new address on a host where anyone can publish', () => {
      assert.match(commentOn(refused('a fetch location changes on a host where anyone can publish')), /It needs a review by a maintainer\./);
    });

    it('names the tests that do not pass, with a link to each', () => {
      const text = commentOn({ ...eligible('failure', [ { name: 'validate_modified_declarations', url: 'https://example.com/job/1' }, { name: 'lint', url: 'https://example.com/job/2' } ]), services: [{ id: 'PayPal', types: ['Privacy Policy'] }] });

      assert.match(text, /It meets the criteria for an automatic merge, but its tests do not pass: \[validate_modified_declarations\]\(https:\/\/example\.com\/job\/1\) and \[lint\]\(https:\/\/example\.com\/job\/2\)\. Their details tell why, for instance that this document could not be fetched or read with this change\./);
      assert.match(text, /Once you update the pull request, its tests run again, and it will be merged if they pass\./);
    });

    for (const reason of [ 'the pull request is a draft', 'the pull request has the "no auto-merge" label', 'the pull request changed while it was being evaluated', 'the evaluation could not be completed' ]) {
      it(`does not comment when ${reason}`, () => {
        assert.equal(commentOn(refused(reason)), null);
      });
    }

    it('tells a pull request whose tests pass that it will be merged, and what it changes', () => {
      const text = commentOn({ ...eligible('success'), services: [{ id: 'Forbes', types: ['Privacy Policy'] }] });

      assert.ok(text.startsWith(COMMENT_MARKER));
      assert.match(text, /Thank you for this contribution! It can be merged automatically, as it meets the criteria for an automatic merge: it only adjusts how we extract the Privacy Policy of Forbes, a document we already track\./);
      assert.match(text, /Its tests pass: it will be merged by this run of the automatic merge or the next one\./);
    });

    it('tells a pull request whose tests are not finished that it will be merged once they pass, naming every document it changes', () => {
      const text = commentOn({ ...eligible('pending'), services: [ { id: 'A', types: [ 'Terms of Service', 'Privacy Policy' ] }, { id: 'B', types: ['Imprint'] } ] });

      assert.match(text, /we extract the Terms of Service and Privacy Policy of A and the Imprint of B, documents we already track\./);
      assert.match(text, /It will be merged once its tests pass\./);
    });

    it('tells a pull request whose merge GitHub refused at every attempt that a maintainer reviews it', () => {
      const text = commentOn({ ...eligible('success'), mergeFailures: MERGE_ATTEMPTS, services: [{ id: 'Forbes', types: ['Privacy Policy'] }] });

      assert.match(text, new RegExp(`It meets the criteria for an automatic merge and its tests pass, but GitHub refused to merge it ${MERGE_ATTEMPTS} times: the summaries of the runs of the automatic merge tell why\\.`));
      assert.match(text, /It needs a review by a maintainer\. A new commit on the pull request lets it be tried again\./);
      assert.doesNotMatch(text, /will be merged/);
    });

    it('still tells a pull request whose merge failed fewer times that it will be merged', () => {
      assert.match(commentOn({ ...eligible('success'), mergeFailures: MERGE_ATTEMPTS - 1, services: [{ id: 'Forbes', types: ['Privacy Policy'] }] }), /it will be merged by this run of the automatic merge or the next one/);
    });

    it('tells about failing tests rather than about earlier merges, which they would not explain', () => {
      assert.equal(mergeGivenUp({ ...eligible('failure'), mergeFailures: MERGE_ATTEMPTS }), false);
    });

    it('links to the criteria when their address is known', () => {
      const text = commentFor({ ...eligible('success'), services: [{ id: 'Forbes', types: ['Privacy Policy'] }] }, { criteriaUrl: 'https://example.com/criteria' });

      assert.match(text, /\[the criteria for an automatic merge\]\(https:\/\/example\.com\/criteria\)/);
    });
  });

  describe('merged pull request', () => {
    const decision = { number: 3, eligible: true, headSha: '09f8be9aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', services: [{ id: 'Forbes', types: ['Privacy Policy'] }] };
    const criteriaUrl = 'https://github.com/owner/auto-merge/blob/sha/README.md#what-is-merged';
    const text = mergedComment(decision, { runUrl: 'https://github.com/owner/repository/actions/runs/2', criteriaUrl });

    it('replaces the comment of the pull request, as the comments of the other runs do', () => {
      assert.ok(text.startsWith(COMMENT_MARKER));
    });

    it('thanks the contributor and says that the pull request meets the criteria, and what it changes', () => {
      assert.match(text, /Thank you for this contribution! It was merged automatically, as it meets \[the criteria for an automatic merge\]\(https:\/\/github\.com\/owner\/auto-merge\/blob\/sha\/README\.md#what-is-merged\): it only adjusts how we extract the Privacy Policy of Forbes, a document we already track, and its tests pass: this document can still be fetched and read\./);
    });

    it('says that nobody reviewed it and that a second look is welcome', () => {
      assert.match(text, /No one has reviewed it yet, though, and a second look is always welcome: if the next version recorded for this document looks wrong, please open an issue or propose a fix in a new pull request\./);
    });

    it('links to the run that merged it', () => {
      assert.match(text, /\[Details of the automatic merge\]\(https:\/\/github\.com\/owner\/repository\/actions\/runs\/2\)/);
    });

    it('names the criteria without a link when their address is unknown', () => {
      assert.match(mergedComment(decision, { runUrl: 'https://example.com' }), /as it meets the criteria for an automatic merge:/);
    });
  });

  // Every reason the rules can give, with what its contributor is told: a new reason has to be added here, so that someone decides who acts on it
  describe('every refusal of the rules', () => {
    const TO_A_MAINTAINER = 'A maintainer reviews it';
    const TO_THE_AUTHOR = 'Its author updates it';
    const AGAIN = 'Evaluated again by the next run';

    // [ reason, comment, next step ]: "maintainer" and "author" are the two comments a refusal can get, null leaves the pull request without a comment
    const REFUSALS = [
      [ 'the pull request is a draft', null, TO_THE_AUTHOR ],
      [ 'the pull request has the "no auto-merge" label', null, TO_A_MAINTAINER ],
      [ 'the pull request changed while it was being evaluated', null, AGAIN ],
      [ 'the evaluation could not be completed', null, AGAIN ],

      [ 'the pull request adds a new service', 'maintainer', TO_A_MAINTAINER ],
      [ 'the pull request adds or removes terms types', 'maintainer', TO_A_MAINTAINER ],
      [ 'the pull request changes more than the terms of a service, such as its name', 'maintainer', TO_A_MAINTAINER ],
      [ 'the pull request changes more than the selectors of a document or its address on the same website', 'maintainer', TO_A_MAINTAINER ],
      [ 'the pull request changes something else than JSON files in the declarations directory', 'maintainer', TO_A_MAINTAINER ],
      [ 'the pull request changes something that is not a regular file', 'maintainer', TO_A_MAINTAINER ],
      [ 'the pull request deletes a file', 'maintainer', TO_A_MAINTAINER ],
      [ 'a fetch location changes on a host where anyone can publish', 'maintainer', TO_A_MAINTAINER ],

      [ 'the pull request does not target main', 'author', TO_THE_AUTHOR ],
      [ 'native auto-merge is enabled on the pull request', 'author', TO_THE_AUTHOR ],
      [ 'the pull request changes nothing', 'author', TO_THE_AUTHOR ],
      [ 'the pull request changes too many files', 'author', TO_THE_AUTHOR ],
      [ 'a changed file has also changed on main since the pull request branched off: rebase it', 'author', TO_THE_AUTHOR ],
      [ 'a declaration changes while its history file does not', 'author', TO_THE_AUTHOR ],
      [ 'a history file changes while its declaration does not', 'author', TO_THE_AUTHOR ],
      [ 'a declaration file changes without changing any terms', 'author', TO_THE_AUTHOR ],
      [ 'a declaration has no terms', 'author', TO_THE_AUTHOR ],
      [ 'a declaration combines too many documents', 'author', TO_THE_AUTHOR ],
      [ 'a file is too large', 'author', TO_THE_AUTHOR ],
      [ 'a file starts with a byte order mark', 'author', TO_THE_AUTHOR ],
      [ 'a file is not valid UTF-8', 'author', TO_THE_AUTHOR ],
      [ 'a file is not valid JSON', 'author', TO_THE_AUTHOR ],
      [ 'a file is nested too deeply', 'author', TO_THE_AUTHOR ],
      [ 'a file holds the same key twice in one object', 'author', TO_THE_AUTHOR ],
      [ 'a file holds a "__proto__" key', 'author', TO_THE_AUTHOR ],
      [ 'a history file is not an object', 'author', TO_THE_AUTHOR ],
      [ 'a history file adds terms that the declaration does not have', 'author', TO_THE_AUTHOR ],
      [ 'a history file drops existing entries', 'author', TO_THE_AUTHOR ],
      [ 'a history file changes or moves existing entries', 'author', TO_THE_AUTHOR ],
      [ 'a history file gains an entry for terms whose declaration is unchanged', 'author', TO_THE_AUTHOR ],
      [ 'each modified terms declaration needs exactly one new history entry, added last', 'author', TO_THE_AUTHOR ],
      [ 'a history entry is not an object', 'author', TO_THE_AUTHOR ],
      [ 'a new history entry differs from the declaration it replaces', 'author', TO_THE_AUTHOR ],
      [ 'a new history entry has no valid "validUntil" date', 'author', TO_THE_AUTHOR ],
      [ 'a new history entry is valid until a date in the future', 'author', TO_THE_AUTHOR ],
      [ 'a new history entry is not more recent than the existing ones', 'author', TO_THE_AUTHOR ],
      [ 'a fetch location is too long', 'author', TO_THE_AUTHOR ],
      [ 'a fetch location is not a valid URL', 'author', TO_THE_AUTHOR ],
      [ 'a fetch location does not use https', 'author', TO_THE_AUTHOR ],
      [ 'a fetch location holds credentials', 'author', TO_THE_AUTHOR ],
      [ 'a fetch location sets a port', 'author', TO_THE_AUTHOR ],
      [ 'a fetch location is not in canonical form', 'author', TO_THE_AUTHOR ],
      [ 'a fetch location targets an IP address', 'author', TO_THE_AUTHOR ],
      [ 'a fetch location targets a host that is not a public domain name', 'author', TO_THE_AUTHOR ],
      [ 'a fetch location uses an internationalized host name', 'author', TO_THE_AUTHOR ],
    ];

    const COMMENTS = {
      maintainer: /^Thank you for this contribution! It cannot be merged automatically, because .+: only changes that meet the criteria for an automatic merge are merged without a review\.\n\nIt needs a review by a maintainer\.$/,
      author: /^Thank you for this contribution! It cannot be merged automatically yet, because .+\.\n\nOnce you update the pull request, it will be checked again at the next run of the automatic merge\. If the change cannot be made this way, it needs a review by a maintainer\.$/,
    };

    it('lists every reason the rules can give', () => {
      const source = fs.readFileSync(new URL('./gate.js', import.meta.url), 'utf8').replaceAll('${NO_AUTO_MERGE_LABEL}', 'no auto-merge');
      const reasons = [...source.matchAll(/refuse\((['`])(.+?)\1\)|reason: '(.+?)'/g)].map(match => match[2] ?? match[3]).filter(reason => reason !== 'eligible');

      reasons.push('the evaluation could not be completed');

      assert.deepEqual(new Set(reasons), new Set(REFUSALS.map(([reason]) => reason)));
    });

    for (const [ reason, comment, nextStep ] of REFUSALS) {
      it(`${comment ? `tells the ${comment}` : 'says nothing'} when ${reason}`, () => {
        const text = commentOn(refused(reason));

        if (comment) {
          assert.match(text.replace(`${COMMENT_MARKER}\n\n`, ''), COMMENTS[comment]);
        } else {
          assert.equal(text, null);
        }

        assert.equal(nextStepOf(refused(reason)), nextStep);
      });
    }
  });

  describe('next step', () => {
    it('merges a pull request whose tests pass', () => assert.match(nextStepOf(eligible('success')), /^Merged by this run/));
    it('waits for tests that are running', () => assert.equal(nextStepOf(eligible('pending')), 'Merged once its tests pass'));
    it('leaves failing tests to the author', () => assert.equal(nextStepOf(eligible('failure')), 'Its author fixes its tests'));
    it('leaves to a maintainer a pull request whose merge GitHub refused at every attempt', () => assert.equal(nextStepOf({ ...eligible('success'), mergeFailures: MERGE_ATTEMPTS }), 'A maintainer reviews it'));
    it('leaves to a maintainer what is outside the criteria', () => assert.equal(nextStepOf(refused('the pull request adds a new service')), 'A maintainer reviews it'));
    it('leaves to a maintainer a pull request with the "no auto-merge" label', () => assert.equal(nextStepOf(refused('the pull request has the "no auto-merge" label')), 'A maintainer reviews it'));
    it('leaves to the author what the author can fix', () => assert.equal(nextStepOf(refused('a changed file has also changed on main since the pull request branched off: rebase it')), 'Its author updates it'));
    it('evaluates again what could not be evaluated', () => assert.equal(nextStepOf(refused('the evaluation could not be completed')), 'Evaluated again by the next run'));
  });

  describe('publication', () => {
    const own = (id, body) => ({ id, body, user: { login: COMMENT_AUTHOR } });

    function fakeGitHub(comments) {
      return { list: mock.fn(async () => comments), post: mock.fn(async () => ({})), patch: mock.fn(async () => ({})) };
    }

    it('posts a comment when there is none', async () => {
      const github = fakeGitHub([]);

      await setComment(github, 7, () => `${COMMENT_MARKER}\n\nnew`);

      assert.equal(github.post.mock.callCount(), 1);
      assert.equal(github.post.mock.calls[0].arguments[0], '/repos/{repository}/issues/7/comments');
      assert.equal(github.patch.mock.callCount(), 0);
    });

    it('edits its own comment in place instead of posting another one', async () => {
      const github = fakeGitHub([ own(3, `${COMMENT_MARKER}\n\nold`) ]);

      await setComment(github, 7, () => `${COMMENT_MARKER}\n\nnew`);

      assert.equal(github.post.mock.callCount(), 0);
      assert.equal(github.patch.mock.calls[0].arguments[0], '/repos/{repository}/issues/comments/3');
    });

    it('does nothing when its comment already says the same', async () => {
      const github = fakeGitHub([own(3, `${COMMENT_MARKER}\n\nsame`)]);

      await setComment(github, 7, () => `${COMMENT_MARKER}\n\nsame`);

      assert.equal(github.post.mock.callCount() + github.patch.mock.callCount(), 0);
    });

    it('ignores the same marker in a comment written by someone else', async () => {
      const github = fakeGitHub([{ id: 4, body: `${COMMENT_MARKER}\n\nforged`, user: { login: 'someone' } }]);
      let hasComment;

      await setComment(github, 7, context => { ({ hasComment } = context);

        return null; });

      assert.equal(hasComment, false);
    });

    it('leaves the pull request as it is when there is nothing to say', async () => {
      const github = fakeGitHub([own(3, `${COMMENT_MARKER}\n\nold`)]);

      await setComment(github, 7, () => null);

      assert.equal(github.post.mock.callCount() + github.patch.mock.callCount(), 0);
    });
  });

  // What a contributor sees on a pull request, one hourly run after the other
  describe('across runs', () => {
    const services = [{ id: 'Forbes', types: ['Privacy Policy'] }];

    function fakeRepository() {
      const comments = [];

      return {
        comments,
        list: async () => comments,
        post: async (path, { body: text }) => comments.push({ id: comments.length + 1, body: text, user: { login: COMMENT_AUTHOR } }),
        patch: async (path, { body: text }) => { comments.find(({ id }) => id === Number(path.split('/').at(-1))).body = text; },
      };
    }

    it('keeps a single comment that follows the pull request from its refusal to its merge', async () => {
      const github = fakeRepository();
      const run = decision => setComment(github, 1, () => commentFor(decision, {}));
      const seen = [];

      for (const decision of [
        refused('a declaration changes while its history file does not'),
        { ...eligible('pending'), services },
        { ...eligible('failure', [{ name: 'validate_modified_declarations', url: 'https://example.com/job/1' }]), services },
        { ...eligible('pending'), services },
        { ...eligible('success'), services },
      ]) {
        await run(decision);
        seen.push(github.comments[0].body);
      }

      await setComment(github, 1, () => mergedComment({ ...eligible('success'), services }, { runUrl: 'https://example.com/run' }));
      seen.push(github.comments[0].body);

      assert.equal(github.comments.length, 1);
      assert.match(seen[0], /cannot be merged automatically yet, because a declaration changes while its history file does not/);
      assert.match(seen[1], /It will be merged once its tests pass\./);
      assert.match(seen[2], /its tests do not pass: \[validate_modified_declarations\]/);
      assert.match(seen[3], /It will be merged once its tests pass\./);
      assert.match(seen[4], /Its tests pass: it will be merged by this run of the automatic merge or the next one\./);
      assert.match(seen[5], /It was merged automatically/);
    });

    it('leaves the comment of a pull request that a maintainer takes over as it was', async () => {
      const github = fakeRepository();

      await setComment(github, 1, () => commentFor(refused('the pull request adds a new service'), {}));
      const before = github.comments[0].body;

      await setComment(github, 1, () => commentFor(refused('the pull request has the "no auto-merge" label'), {}));

      assert.equal(github.comments[0].body, before);
    });
  });
});
