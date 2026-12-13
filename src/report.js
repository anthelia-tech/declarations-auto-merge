#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { commentFor, MERGE_REFUSED, mergeGivenUp, nextStepOf, reasonOf, setComment } from './comment.js';
import { createGitHub, setStatus } from './github.js';

const DESCRIPTION_LIMIT = 140;

const { values: options } = parseArgs({ options: { decisions: { type: 'string' } } });
const { decisions } = JSON.parse(fs.readFileSync(options.decisions));
const github = createGitHub({ token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY });
// The criteria are those of the repository of this workflow, at the version that ran
const criteriaUrl = process.env.AUTO_MERGE_REPOSITORY && process.env.AUTO_MERGE_SHA && `${process.env.GITHUB_SERVER_URL}/${process.env.AUTO_MERGE_REPOSITORY}/blob/${process.env.AUTO_MERGE_SHA}/README.md#what-is-merged`;
const runUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
const STATES = { success: 'success', pending: 'pending', failure: 'failure' };
const rows = [];

const pullRequestUrl = number => `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/pull/${number}`;

// Whether the pull request meets the criteria, and why not
function criteriaOf(decision) {
  return decision.eligible ? 'Met' : `Not met: ${reasonOf(decision)}`;
}

// A pull request that does not meet the criteria is not merged whatever its tests say: they are not read
function testsOf(decision) {
  if (!decision.eligible) {
    return '';
  }

  const { state, failing, missing = [] } = decision.checks;

  if (state === 'failure') {
    return `Failed: ${failing.map(({ name, url }) => (url ? `[${name}](${url})` : name)).join(', ')}`;
  }

  // A required test that never appears may be misspelled in the required-checks input: its name tells
  if (state === 'pending' && missing.length) {
    return `Waiting for: ${missing.join(', ')}`;
  }

  return { success: 'Passed', pending: 'Running' }[state];
}

// Read in the summary of the run and, for the pull requests within scope, as the description of their status
function outcomeOf(decision) {
  if (!decision.eligible) {
    return `Not merged automatically: ${decision.reason}`;
  }

  if (mergeGivenUp(decision)) {
    return `Not merged automatically: ${MERGE_REFUSED}`;
  }

  return {
    success: 'Can be merged automatically',
    pending: 'Can be merged automatically, once its tests pass',
    failure: 'Not merged automatically: its tests do not pass',
  }[decision.checks.state];
}

function count(number, noun) {
  return `${number} ${noun}${number === 1 ? '' : 's'}`;
}

// A run looks at every open pull request, which its summary says first, since the number in its title is the one of the run
function introductionOf(decisions) {
  const mergeable = decisions.filter(decision => decision.eligible && decision.checks.state === 'success' && !mergeGivenUp(decision)).length;
  const others = decisions.length - mergeable;
  const looked = `This run looked at the ${count(decisions.length, 'open pull request')}`;
  const merges = 'The merge job, below, tells which ones were merged.';

  if (!decisions.length) {
    return 'This run found no open pull request.';
  }

  if (!mergeable) {
    return `${looked}: none can be merged automatically.`;
  }

  if (!others) {
    return `${looked}: ${decisions.length === 1 ? 'it can' : 'all can'} be merged automatically. ${merges}`;
  }

  return `${looked}: ${mergeable} can be merged automatically, ${others} ${others === 1 ? 'is left as it is' : 'are left as they are'}. ${merges}`;
}

for (const decision of decisions) {
  const outcome = outcomeOf(decision);

  rows.push(`| [#${decision.number}](${pullRequestUrl(decision.number)}) | ${criteriaOf(decision)} | ${testsOf(decision)} | ${nextStepOf(decision)} |`);

  try {
    await setComment(github, decision.number, () => commentFor(decision, { criteriaUrl }));
  } catch (error) {
    console.error(`#${decision.number}: comment not set (${error.message})`);
    process.exitCode = 1;
  }

  // A status is only posted where the tests are meant to decide: pull requests left to a maintainer only get the comment
  if (!decision.withinScope || !decision.headSha) {
    continue;
  }

  try {
    await setStatus(github, decision.headSha, {
      state: decision.eligible && !mergeGivenUp(decision) ? STATES[decision.checks.state] : 'failure',
      description: outcome.slice(0, DESCRIPTION_LIMIT),
      // A failing test leads to its log, where the reason is
      targetUrl: decision.checks?.failing[0]?.url ?? runUrl,
    });
  } catch (error) {
    console.error(`#${decision.number}: status not set (${error.message})`);
    process.exitCode = 1;
  }
}

if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '### Evaluation',
    '',
    introductionOf(decisions),
    '',
    '| Pull request | Criteria for an automatic merge | Tests | Next step |',
    '|---|---|---|---|',
    ...rows,
    '',
  ].join('\n'));
}
