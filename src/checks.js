#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { checksOf, createGitHub, ownApproval, requiredChecksFrom } from './github.js';

const { values: options } = parseArgs({ options: { decisions: { type: 'string' } } });

const report = JSON.parse(fs.readFileSync(options.decisions));
const github = createGitHub({ token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY });
const required = requiredChecksFrom(process.env.REQUIRED_CHECKS);

if (!required.length) {
  console.log('::warning::No required-checks input: any test that passes counts as a success, and only the protection of main stops a pull request whose required tests have not run');
}

// Only the pull requests that the rules accept depend on their tests: the others are not merged whatever their tests say
for (const decision of report.decisions.filter(({ eligible }) => eligible)) {
  decision.checks = await checksOf(github, decision.headSha, { required });
  // The attempts of earlier runs to merge this commit, so that the comment and the status say when they all failed
  decision.mergeFailures = ownApproval(await github.list(`/repos/{repository}/pulls/${decision.number}/reviews?per_page=100`), { sha: decision.headSha }).failures;
  console.log(`#${decision.number}\ttests ${decision.checks.state}${decision.checks.failing.length ? `: ${decision.checks.failing.map(({ name }) => name).join(', ')}` : ''}${decision.checks.missing.length ? `, waiting for ${decision.checks.missing.join(', ')}` : ''}${decision.mergeFailures ? `, ${decision.mergeFailures} failed merge(s)` : ''}`);
}

fs.writeFileSync(options.decisions, JSON.stringify(report, null, 2));
