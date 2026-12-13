#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { commentFor, MERGE_REFUSED, mergedComment, mergeGivenUp, setComment } from './comment.js';
import { createGit, evaluate, loadConfig } from './gate.js';
import { checksOf, createGitHub, isPassingRefusal, MERGE_ATTEMPTS, ownApproval, requiredChecksFrom, REVIEW_MARKER, setStatus } from './github.js';

export const MERGED_LABEL = 'auto-merged';
// Within a run, a merge that GitHub cannot do yet is tried again after a pause, before it counts as one failed attempt
export const MERGE_TRIES = 3;
const MERGE_PAUSE = 10_000;

const sleep = milliseconds => new Promise(resolve => { setTimeout(resolve, milliseconds); });

// Whether an issue is about one of the services of the pull request: its title names it, as in the issues that the tracking opens when it fails, such as "Fix Forbes - Privacy Policy"
export function isAbout(issue, services) {
  return services.some(({ id, name }) => [ id, name ].some(word => word && issue.title?.includes(word)));
}

// GitHub closes the issues a pull request fixes on behalf of whoever merges it, and the merging application has no right on issues: it is done here instead
// The list comes from the description of the pull request, which nobody reviewed: only the issues about the services it changes are closed, the others are left to a maintainer
async function closeLinkedIssues(reader, { number: pullRequestNumber, services }, { repository, log }) {
  const [ owner, name ] = repository.split('/');
  const { data } = await reader.post('https://api.github.com/graphql', {
    query: 'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { closingIssuesReferences(first: 50) { nodes { number state title repository { nameWithOwner } } } } } }',
    variables: { owner, name, number: pullRequestNumber },
  });

  for (const issue of data.repository.pullRequest.closingIssuesReferences.nodes) {
    if (issue.state !== 'OPEN' || issue.repository.nameWithOwner !== repository) {
      continue;
    }

    if (!isAbout(issue, services)) {
      log(`#${pullRequestNumber}: issue #${issue.number} left open, its title names none of the services of the pull request`);
      continue;
    }

    await reader.patch(`/repos/{repository}/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' });
    log(`#${pullRequestNumber}: closed issue #${issue.number}`);
  }
}

// A required test that is not on the pull request is pending too, but nothing runs: a misspelled name in required-checks would otherwise read as tests that never finish
export function notPassingOutcome({ state, missing = [] }) {
  if (state !== 'pending') {
    return 'Not merged: its tests do not pass';
  }

  if (missing.length) {
    return `Not merged yet: waiting for ${missing.join(', ')}, which is not on the pull request, a later run merges it once ${missing.length > 1 ? 'they pass' : 'it passes'}`;
  }

  return 'Not merged yet: its tests are running, a later run merges it once they pass';
}

// Merges the pull requests that the evaluation accepts and whose tests pass, up to the limit, and returns what happened to each.
// reader acts with the token of the workflow, merger with the one of the App; reevaluate(pullRequest) fetches main and the pull request again and applies the rules
export async function mergeAll(decisions, { reader, merger, reevaluate, required = [], limit, dryRun = false, login, repository, runUrl, criteriaUrl, pause = sleep, log = console.log }) {
  let merged = 0;
  let complete = true;
  const outcomes = [];

  // What happened to each pull request, in the log and, unless the evaluation already says it, in the summary of the run
  function record(number, outcome, { known = false } = {}) {
    log(`#${number}: ${outcome}`);
    outcomes.push({ number, outcome, known });
  }

  async function mergePullRequest(number, body) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await merger.put(`/repos/{repository}/pulls/${number}/merge`, body);
      } catch (error) {
        if (!isPassingRefusal(error) || attempt >= MERGE_TRIES) {
          throw error;
        }

        log(`#${number}: merge not possible yet (${error.message}), tried again`);
        await pause(attempt * MERGE_PAUSE);
      }
    }
  }

  for (const decision of decisions.filter(({ eligible }) => eligible)) {
    if (mergeGivenUp(decision)) {
      record(decision.number, `Not merged: ${MERGE_REFUSED}, a maintainer reviews it`, { known: true });
      continue;
    }

    if (decision.checks.state !== 'success') {
      record(decision.number, notPassingOutcome(decision.checks), { known: true });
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
      const current = reevaluate(pullRequest);

      if (pullRequest.state !== 'open' || !current.eligible || current.headSha !== decision.headSha || JSON.stringify(current.files) !== JSON.stringify(decision.files)) {
        record(decision.number, `It changed since it was evaluated (${current.reason})`);
        continue;
      }

      // A test may have been run again since the evaluation, on the same commit
      const { state } = await checksOf(reader, decision.headSha, { required });

      if (state !== 'success') {
        record(decision.number, `Its tests changed since it was evaluated (${state})`);
        continue;
      }

      const own = ownApproval(await reader.list(`/repos/{repository}/pulls/${decision.number}/reviews?per_page=100`), { login, sha: decision.headSha });

      if (own.failedBefore) {
        record(decision.number, `Not merged: ${MERGE_REFUSED}, a maintainer reviews it`);
        continue;
      }

      review = own.approval;
      ({ failures } = own);
    } catch (error) {
      record(decision.number, `It could not be checked again (${error.message})`);
      complete = false;
      continue;
    }

    const title = `Update ${decision.services.map(service => service.id).join(', ')} (#${decision.number})`;
    const message = `Merged automatically: it meets the criteria for an automatic merge and its tests pass on ${decision.headSha}.`;

    if (dryRun) {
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
          await merger.put(`/repos/{repository}/pulls/${decision.number}/reviews/${review.id}/dismissals`, { message: 'The automatic merge failed.', event: 'DISMISS' }).catch(dismissalError => log(`#${decision.number}: approval not dismissed (${dismissalError.message})`));
        }

        failures++;

        if (failures < MERGE_ATTEMPTS) {
          record(decision.number, `GitHub refused the merge, attempt ${failures} of ${MERGE_ATTEMPTS}, the next run tries again (${error.message})`);
          continue;
        }

        record(decision.number, `GitHub refused the merge, attempt ${failures} of ${MERGE_ATTEMPTS}, a maintainer reviews it (${error.message})`);
        // The report of this run already told that the pull request would be merged: it is told now that it will not
        const givenUp = { ...decision, mergeFailures: failures };

        await setComment(reader, decision.number, () => commentFor(givenUp, { criteriaUrl })).catch(commentError => log(`#${decision.number}: comment not set (${commentError.message})`));
        await setStatus(reader, decision.headSha, { state: 'failure', description: `Not merged automatically: ${MERGE_REFUSED}`, targetUrl: runUrl }).catch(statusError => log(`#${decision.number}: status not set (${statusError.message})`));
        continue;
      }
    }

    merged++;
    record(decision.number, 'Merged');
    await setComment(reader, decision.number, () => mergedComment(decision, { runUrl, criteriaUrl })).catch(error => log(`#${decision.number}: comment not set (${error.message})`));
    await merger.post(`/repos/{repository}/issues/${decision.number}/labels`, { labels: [MERGED_LABEL] }).catch(error => log(`#${decision.number}: label not set (${error.message})`));
    await closeLinkedIssues(reader, decision, { repository, log }).catch(error => log(`#${decision.number}: linked issues not closed (${error.message})`));
  }

  return { merged, outcomes, complete };
}

export function summaryOf({ outcomes }, { dryRun = false, pullRequestLink }) {
  const isMerged = ({ outcome }) => outcome === 'Merged' || outcome.startsWith('Would be merged');
  const mergedOnes = outcomes.filter(isMerged).map(({ number }) => pullRequestLink(number));
  // The pull requests that the evaluation said could be merged, and that were not: only the merge job can tell why
  const notMerged = outcomes.filter(outcome => !outcome.known && !isMerged(outcome));
  const verb = dryRun ? 'would merge' : 'merged';

  return [
    '### Merge',
    '',
    mergedOnes.length ? `This run ${verb} ${mergedOnes.length === 1 ? '1 pull request' : `${mergedOnes.length} pull requests`}: ${mergedOnes.join(', ')}.` : `This run ${verb} no pull request.`,
    '',
    ...(notMerged.length ? [ 'Not merged by this run, although the evaluation said they could be:', '', '| Pull request | Reason |', '|---|---|', ...notMerged.map(({ number, outcome }) => `| ${pullRequestLink(number)} | ${outcome} |`) ] : []),
    '',
  ].join('\n');
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      decisions: { type: 'string' },
      config: { type: 'string' },
      limit: { type: 'string', default: '2' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repository } = process.env;
  const config = loadConfig(options.config);
  const { decisions } = JSON.parse(fs.readFileSync(options.decisions));
  const git = createGit('.');
  const dryRun = options['dry-run'];
  // The checkout keeps no credentials, which a private repository needs: the token is given to Git through its environment, for these fetches only
  const gitEnvironment = {
    ...process.env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${server}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${process.env.GITHUB_TOKEN}`).toString('base64')}`,
  };

  const result = await mergeAll(decisions, {
    reader: createGitHub({ token: process.env.GITHUB_TOKEN, repository }),
    merger: createGitHub({ token: process.env.MERGE_TOKEN, repository }),
    reevaluate(pullRequest) {
      execFileSync('git', [ 'fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main', `+refs/pull/${pullRequest.number}/head:refs/pr/${pullRequest.number}` ], { env: gitEnvironment });

      return evaluate({ pullRequest, git, config });
    },
    required: requiredChecksFrom(process.env.REQUIRED_CHECKS),
    limit: Number.parseInt(options.limit, 10) || 0,
    dryRun,
    login: process.env.MERGE_BOT,
    repository,
    runUrl: `${server}/${repository}/actions/runs/${process.env.GITHUB_RUN_ID}`,
    // The criteria are those of the repository of this workflow, at the version that ran
    criteriaUrl: process.env.AUTO_MERGE_REPOSITORY && process.env.AUTO_MERGE_SHA && `${server}/${process.env.AUTO_MERGE_REPOSITORY}/blob/${process.env.AUTO_MERGE_SHA}/README.md#what-is-merged`,
  });

  console.log(`${result.merged} pull request(s) ${dryRun ? 'would be ' : ''}merged`);

  if (!result.complete) {
    process.exitCode = 1;
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryOf(result, { dryRun, pullRequestLink: number => `[#${number}](${server}/${repository}/pull/${number})` }));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
