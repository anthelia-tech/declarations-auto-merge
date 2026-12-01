#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { checksOf, createGitHub } from './github.js';

const { values: options } = parseArgs({ options: { decisions: { type: 'string' } } });

const report = JSON.parse(fs.readFileSync(options.decisions));
const github = createGitHub({ token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY });

// Only the pull requests that the rules accept depend on their tests: the others are not merged whatever their tests say
for (const decision of report.decisions.filter(({ eligible }) => eligible)) {
  decision.checks = await checksOf(github, decision.headSha);
  console.log(`#${decision.number}\ttests ${decision.checks.state}${decision.checks.failing.length ? `: ${decision.checks.failing.map(({ name }) => name).join(', ')}` : ''}`);
}

fs.writeFileSync(options.decisions, JSON.stringify(report, null, 2));
