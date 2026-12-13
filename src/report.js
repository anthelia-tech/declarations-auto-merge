#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { commentFor, MERGE_REFUSED, mergeGivenUp, nextStepOf, reasonOf, setComment } from './comment.js';
import { createGitHub, setStatus } from './github.js';

const DESCRIPTION_LIMIT = 140;
const STATES = { success: 'success', pending: 'pending', failure: 'failure' };

export const MERGES_OFF = 'Meets the criteria for an automatic merge, but automatic merges are off in this collection';

// Whether the pull request meets the criteria, and why not
function criteriaOf(decision) {
  return decision.eligible ? 'Met' : `Not met: ${reasonOf(decision)}`;
}

// A pull request that does not meet the criteria is not merged whatever its tests say: they are not read
export function testsOf(decision) {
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
export function outcomeOf(decision, { mergesEnabled = true } = {}) {
  if (!decision.eligible) {
    return `Not merged automatically: ${decision.reason}`;
  }

  if (mergeGivenUp(decision)) {
    return `Not merged automatically: ${MERGE_REFUSED}`;
  }

  if (decision.checks.state === 'failure') {
    return 'Not merged automatically: its tests do not pass';
  }

  if (!mergesEnabled) {
    return MERGES_OFF;
  }

  return decision.checks.state === 'success' ? 'Can be merged automatically' : 'Can be merged automatically, once its tests pass';
}

function count(number, noun) {
  return `${number} ${noun}${number === 1 ? '' : 's'}`;
}

// A run looks at every open pull request, which its summary says first, since the number in its title is the one of the run
export function introductionOf(decisions, { mergesEnabled = true } = {}) {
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

  // Without the App, the merge job does not run: nothing is merged, whatever the rules accept
  if (!mergesEnabled) {
    return `${looked}: ${mergeable} ${mergeable === 1 ? 'meets' : 'meet'} the criteria for an automatic merge and ${mergeable === 1 ? 'has' : 'have'} passing tests, but automatic merges are off in this collection: no App is given to the workflow.`;
  }

  if (!others) {
    return `${looked}: ${decisions.length === 1 ? 'it can' : 'all can'} be merged automatically. ${merges}`;
  }

  return `${looked}: ${mergeable} can be merged automatically, ${others} ${others === 1 ? 'is left as it is' : 'are left as they are'}. ${merges}`;
}

// Sets the comment and the status of each pull request, and returns the summary of the run. Returns whether every pull request could be told where it stands
export async function report(decisions, { github, mergesEnabled = true, criteriaUrl, runUrl, pullRequestUrl, log = console.error }) {
  const rows = [];
  let complete = true;

  for (const decision of decisions) {
    rows.push(`| [#${decision.number}](${pullRequestUrl(decision.number)}) | ${criteriaOf(decision)} | ${testsOf(decision)} | ${nextStepOf(decision, { mergesEnabled })} |`);

    try {
      await setComment(github, decision.number, () => commentFor(decision, { criteriaUrl, mergesEnabled }));
    } catch (error) {
      log(`#${decision.number}: comment not set (${error.message})`);
      complete = false;
    }

    // A status is only posted where the tests are meant to decide: pull requests left to a maintainer only get the comment
    if (!decision.withinScope || !decision.headSha) {
      continue;
    }

    try {
      await setStatus(github, decision.headSha, {
        state: decision.eligible && !mergeGivenUp(decision) ? STATES[decision.checks.state] : 'failure',
        description: outcomeOf(decision, { mergesEnabled }).slice(0, DESCRIPTION_LIMIT),
        // A failing test leads to its log, where the reason is
        targetUrl: decision.checks?.failing[0]?.url ?? runUrl,
      });
    } catch (error) {
      log(`#${decision.number}: status not set (${error.message})`);
      complete = false;
    }
  }

  const summary = [
    '### Evaluation',
    '',
    introductionOf(decisions, { mergesEnabled }),
    '',
    '| Pull request | Criteria for an automatic merge | Tests | Next step |',
    '|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');

  return { complete, summary };
}

async function main() {
  const { values: options } = parseArgs({ options: { decisions: { type: 'string' } } });
  const { decisions } = JSON.parse(fs.readFileSync(options.decisions));
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repository } = process.env;
  const { complete, summary } = await report(decisions, {
    github: createGitHub({ token: process.env.GITHUB_TOKEN, repository }),
    mergesEnabled: process.env.MERGES_ENABLED !== 'false',
    // The criteria are those of the repository of this workflow, at the version that ran
    criteriaUrl: process.env.AUTO_MERGE_REPOSITORY && process.env.AUTO_MERGE_SHA && `${server}/${process.env.AUTO_MERGE_REPOSITORY}/blob/${process.env.AUTO_MERGE_SHA}/README.md#what-is-merged`,
    runUrl: `${server}/${repository}/actions/runs/${process.env.GITHUB_RUN_ID}`,
    pullRequestUrl: number => `${server}/${repository}/pull/${number}`,
  });

  if (!complete) {
    process.exitCode = 1;
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
