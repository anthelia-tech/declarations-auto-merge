#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { commentFor, MERGE_REFUSED, mergedComment, mergeGivenUp, setComment } from './comment.js';
import { createGit, evaluate } from './gate.js';
import { checksOf, createGitHub, isPassingRefusal, MERGE_ATTEMPTS, ownApproval, requiredChecksFrom, REVIEW_MARKER, setStatus } from './github.js';

const MERGED_LABEL = 'auto-merged';
// Within a run, a merge that GitHub cannot do yet is tried again after a pause, before it counts as one failed attempt
const MERGE_TRIES = 3;
const MERGE_PAUSE = 10_000;

const { values: options } = parseArgs({
  options: {
    decisions: { type: 'string' },
    config: { type: 'string', default: fileURLToPath(new URL('./config.json', import.meta.url)) },
    limit: { type: 'string', default: '2' },
    'dry-run': { type: 'boolean', default: false },
  },
});

const config = JSON.parse(fs.readFileSync(options.config));
const { decisions } = JSON.parse(fs.readFileSync(options.decisions));
const limit = Number.parseInt(options.limit, 10) || 0;
const reader = createGitHub({ token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY });
const merger = createGitHub({ token: process.env.MERGE_TOKEN, repository: process.env.GITHUB_REPOSITORY });
const git = createGit('.');
const runUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
// The criteria are those of the repository of this workflow, at the version that ran
const criteriaUrl = process.env.AUTO_MERGE_REPOSITORY && process.env.AUTO_MERGE_SHA && `${process.env.GITHUB_SERVER_URL}/${process.env.AUTO_MERGE_REPOSITORY}/blob/${process.env.AUTO_MERGE_SHA}/README.md#what-is-merged`;
let merged = 0;
const outcomes = [];

// What happened to each pull request, in the log and, unless the evaluation already says it, in the summary of the run
function record(number, outcome, { known = false } = {}) {
  console.log(`#${number}: ${outcome}`);
  outcomes.push({ number, outcome, known });
}

const pause = milliseconds => new Promise(resolve => { setTimeout(resolve, milliseconds); });

async function mergePullRequest(number, body) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await merger.put(`/repos/{repository}/pulls/${number}/merge`, body);
    } catch (error) {
      if (!isPassingRefusal(error) || attempt >= MERGE_TRIES) {
        throw error;
      }

      console.log(`#${number}: merge not possible yet (${error.message}), tried again`);
      await pause(attempt * MERGE_PAUSE);
    }
  }
}

const pullRequestLink = number => `[#${number}](${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/pull/${number})`;

// GitHub closes the issues a pull request fixes on behalf of whoever merges it, and the merging application has no right on issues: it is done here instead
async function closeLinkedIssues(pullRequestNumber) {
  const [ owner, name ] = process.env.GITHUB_REPOSITORY.split('/');
  const { data } = await reader.post('https://api.github.com/graphql', {
    query: 'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { closingIssuesReferences(first: 50) { nodes { number state repository { nameWithOwner } } } } } }',
    variables: { owner, name, number: pullRequestNumber },
  });

  for (const issue of data.repository.pullRequest.closingIssuesReferences.nodes) {
    if (issue.state === 'OPEN' && issue.repository.nameWithOwner === process.env.GITHUB_REPOSITORY) {
      await reader.patch(`/repos/{repository}/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' });
      console.log(`#${pullRequestNumber}: closed issue #${issue.number}`);
    }
  }
}

for (const decision of decisions.filter(({ eligible }) => eligible)) {
  if (mergeGivenUp(decision)) {
    record(decision.number, `Not merged: ${MERGE_REFUSED}, a maintainer reviews it`, { known: true });
    continue;
  }

  if (decision.checks.state !== 'success') {
    record(decision.number, decision.checks.state === 'pending' ? 'Not merged yet: its tests are running, a later run merges it once they pass' : 'Not merged: its tests do not pass', { known: true });
    continue;
  }

  if (merged >= limit) {
    record(decision.number, `This run reached its limit of ${limit} merges, the next run merges it`);
    continue;
  }

  // Earlier merges of this run moved main, and the pull request may have changed since it was evaluated: nothing decided before this point is taken for granted
  let review;
  let failures;

  try {
    const pullRequest = await reader.get(`/repos/{repository}/pulls/${decision.number}`);

    execFileSync('git', [ 'fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main', `+refs/pull/${decision.number}/head:refs/pr/${decision.number}` ]);

    const current = evaluate({ pullRequest, git, config });

    if (pullRequest.state !== 'open' || !current.eligible || current.headSha !== decision.headSha || JSON.stringify(current.files) !== JSON.stringify(decision.files)) {
      record(decision.number, `It changed since it was evaluated (${current.reason})`);
      continue;
    }

    // A test may have been run again since the evaluation, on the same commit
    const { state } = await checksOf(reader, decision.headSha, { required: requiredChecksFrom(process.env.REQUIRED_CHECKS) });

    if (state !== 'success') {
      record(decision.number, `Its tests changed since it was evaluated (${state})`);
      continue;
    }

    const own = ownApproval(await reader.list(`/repos/{repository}/pulls/${decision.number}/reviews?per_page=100`), { login: process.env.MERGE_BOT, sha: decision.headSha });

    if (own.failedBefore) {
      record(decision.number, `Not merged: ${MERGE_REFUSED}, a maintainer reviews it`);
      continue;
    }

    review = own.approval;
    ({ failures } = own);
  } catch (error) {
    record(decision.number, `It could not be checked again (${error.message})`);
    process.exitCode = 1;
    continue;
  }

  const title = `Update ${decision.services.map(service => service.id).join(', ')} (#${decision.number})`;
  const message = `Merged automatically: it meets the criteria for an automatic merge and its tests pass on ${decision.headSha}.`;

  if (options['dry-run']) {
    record(decision.number, `Would be merged as "${title}"`);
    merged++;
    continue;
  }

  try {
    review ??= await merger.post(`/repos/{repository}/pulls/${decision.number}/reviews`, { commit_id: decision.headSha, event: 'APPROVE', body: `${REVIEW_MARKER}\nApproved automatically: it meets the criteria for an automatic merge and its tests pass.` });
    // The title and the message are written here because those of the pull request are free text: "[skip ci]" in them would keep the merge from being deployed
    await mergePullRequest(decision.number, { sha: decision.headSha, merge_method: 'squash', commit_title: title, commit_message: message });
  } catch (error) {
    // An error does not prove that nothing happened: a merge whose answer was lost must not be reported as refused, nor leave an approval behind when it did fail
    const { merged: mergedAnyway } = await reader.get(`/repos/{repository}/pulls/${decision.number}`).catch(() => ({}));

    if (!mergedAnyway) {
      if (review) {
        await merger.put(`/repos/{repository}/pulls/${decision.number}/reviews/${review.id}/dismissals`, { message: 'The automatic merge failed.', event: 'DISMISS' }).catch(dismissalError => console.log(`#${decision.number}: approval not dismissed (${dismissalError.message})`));
      }

      failures++;

      if (failures < MERGE_ATTEMPTS) {
        record(decision.number, `GitHub refused the merge, attempt ${failures} of ${MERGE_ATTEMPTS}, the next run tries again (${error.message})`);
        continue;
      }

      record(decision.number, `GitHub refused the merge, attempt ${failures} of ${MERGE_ATTEMPTS}, a maintainer reviews it (${error.message})`);
      // The report of this run already told that the pull request would be merged: it is told now that it will not
      const givenUp = { ...decision, mergeFailures: failures };

      await setComment(reader, decision.number, () => commentFor(givenUp, { criteriaUrl })).catch(commentError => console.log(`#${decision.number}: comment not set (${commentError.message})`));
      await setStatus(reader, decision.headSha, { state: 'failure', description: `Not merged automatically: ${MERGE_REFUSED}`, targetUrl: runUrl }).catch(statusError => console.log(`#${decision.number}: status not set (${statusError.message})`));
      continue;
    }
  }

  merged++;
  record(decision.number, 'Merged');
  await setComment(reader, decision.number, () => mergedComment(decision, { runUrl, criteriaUrl })).catch(error => console.log(`#${decision.number}: comment not set (${error.message})`));
  await merger.post(`/repos/{repository}/issues/${decision.number}/labels`, { labels: [MERGED_LABEL] }).catch(error => console.log(`#${decision.number}: label not set (${error.message})`));
  await closeLinkedIssues(decision.number).catch(error => console.log(`#${decision.number}: linked issues not closed (${error.message})`));
}

console.log(`${merged} pull request(s) ${options['dry-run'] ? 'would be ' : ''}merged`);

if (process.env.GITHUB_STEP_SUMMARY) {
  const isMerged = ({ outcome }) => outcome === 'Merged' || outcome.startsWith('Would be merged');
  const mergedOnes = outcomes.filter(isMerged).map(({ number }) => pullRequestLink(number));
  // The pull requests that the evaluation said could be merged, and that were not: only the merge job can tell why
  const notMerged = outcomes.filter(outcome => !outcome.known && !isMerged(outcome));
  const verb = options['dry-run'] ? 'would merge' : 'merged';

  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '### Merge',
    '',
    mergedOnes.length ? `This run ${verb} ${mergedOnes.length === 1 ? '1 pull request' : `${mergedOnes.length} pull requests`}: ${mergedOnes.join(', ')}.` : `This run ${verb} no pull request.`,
    '',
    ...(notMerged.length ? [ 'Not merged by this run, although the evaluation said they could be:', '', '| Pull request | Reason |', '|---|---|', ...notMerged.map(({ number, outcome }) => `| ${pullRequestLink(number)} | ${outcome} |`) ] : []),
    '',
  ].join('\n'));
}
