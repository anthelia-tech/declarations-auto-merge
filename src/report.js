#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { commentFor, setComment } from './comment.js';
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

// A pull request refused by the rules is not merged whatever its tests say: they are not reported
function testsOf(decision) {
  if (!decision.eligible) {
    return 'not considered';
  }

  const { state, failing } = decision.checks;

  return state === 'failure' ? `failed: ${failing.map(({ name }) => name).join(', ')}` : { success: 'passed', pending: 'not finished' }[state];
}

// Read in the summary of the run and, for the pull requests within scope, as the description of their status
function outcomeOf(decision) {
  if (!decision.eligible) {
    return `Not merged automatically: ${decision.reason}`;
  }

  return {
    success: 'Can be merged automatically',
    pending: 'Can be merged automatically, once its tests pass',
    failure: 'Not merged automatically: its tests do not pass',
  }[decision.checks.state];
}

for (const decision of decisions) {
  const outcome = outcomeOf(decision);

  rows.push(`| #${decision.number} | ${testsOf(decision)} | ${outcome} |`);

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
      state: decision.eligible ? STATES[decision.checks.state] : 'failure',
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
    'Whether each pull request can be merged automatically, from the rules and from the tests of the collection. The merge job, below, tells which ones were merged.',
    '',
    '| Pull request | Tests | Outcome |',
    '|---|---|---|',
    ...rows,
    '',
  ].join('\n'));
}
