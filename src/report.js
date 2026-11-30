#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { commentFor, setComment } from './comment.js';
import { createGitHub, setStatus, VALIDATION_FAILURE, validationConclusions, validationJobName } from './github.js';

const DESCRIPTION_LIMIT = 140;

const { values: options } = parseArgs({ options: { decisions: { type: 'string' } } });
const { decisions } = JSON.parse(fs.readFileSync(options.decisions));
const github = createGitHub({ token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY });
const conclusions = await validationConclusions(github, process.env.GITHUB_RUN_ID);
// The criteria are those of the repository of this workflow, at the version that ran
const criteriaUrl = process.env.AUTO_MERGE_REPOSITORY && process.env.AUTO_MERGE_SHA && `${process.env.GITHUB_SERVER_URL}/${process.env.AUTO_MERGE_REPOSITORY}/blob/${process.env.AUTO_MERGE_SHA}/README.md#what-is-merged`;
const runUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
const rows = [];

// A pull request refused by the rules is never validated: it is not said to fail a validation it did not go through
function validationOf(decision, validation) {
  if (!decision.eligible) {
    return 'not run';
  }

  return { 'failed-before': 'failed on an earlier run', deferred: 'waiting' }[decision.validation] ?? (validation === 'success' ? 'passed' : 'failed');
}

function outcomeOf(decision, validation) {
  if (!decision.eligible) {
    return decision.reason;
  }

  if (decision.validation === 'failed-before') {
    return 'validation already failed on this commit';
  }

  if (decision.validation === 'deferred') {
    return 'waiting for validation';
  }

  return validation === 'success' ? 'tests pass' : `${VALIDATION_FAILURE}: see the run for details`;
}

for (const decision of decisions) {
  const validation = decision.validation === 'selected' ? conclusions.get(validationJobName(decision.number)) : null;
  const passed = validation === 'success';
  const waiting = decision.eligible && decision.validation === 'deferred';
  const outcome = outcomeOf(decision, validation);

  rows.push(`| #${decision.number} | ${validationOf(decision, validation)} | ${outcome} |`);

  try {
    await setComment(github, decision.number, () => commentFor(decision, { validation, criteriaUrl }));
  } catch (error) {
    console.error(`#${decision.number}: comment not set (${error.message})`);
    process.exitCode = 1;
  }

  // A status is only posted where the tests are meant to decide: pull requests left to a maintainer only get the comment
  if (!decision.withinScope || !decision.headSha || decision.validation === 'failed-before') {
    continue;
  }

  try {
    await setStatus(github, decision.headSha, {
      state: passed ? 'success' : waiting ? 'pending' : 'failure',
      description: outcome.slice(0, DESCRIPTION_LIMIT),
      targetUrl: runUrl,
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
    'Whether each pull request can be merged automatically. The merge job, below, tells which ones were merged.',
    '',
    '| Pull request | Validation | Outcome |',
    '|---|---|---|',
    ...rows,
    '',
  ].join('\n'));
}
