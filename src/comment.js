import { MERGE_ATTEMPTS } from './github.js';

export const COMMENT_MARKER = '<!-- auto-merge -->';
export const COMMENT_AUTHOR = 'github-actions[bot]';
export const MERGE_REFUSED = `GitHub refused to merge it ${MERGE_ATTEMPTS} times`;

// A pull request whose tests pass, but whose merge GitHub refused at each attempt: the workflow stops trying until a new commit, and a maintainer takes over
export function mergeGivenUp(decision) {
  return Boolean(decision.eligible && decision.checks?.state === 'success' && (decision.mergeFailures ?? 0) >= MERGE_ATTEMPTS);
}

// Refusals that no change to the pull request can lift: the pull request is outside what merges on its own
const LEFT_TO_A_MAINTAINER = [
  /adds a new service/,
  /adds or removes terms/,
  /changes more than/,
  /something else than JSON files/,
  /deletes a file/,
  /not a regular file/,
  /host where anyone can publish/,
];

// Refusals that say nothing about the content: the pull request is left without a comment
const NOT_COMMENTED = [
  /is a draft/,
  /has the "no auto-merge" label/,
  /changed while it was being evaluated/,
  /could not be completed/,
];

// What happens next to a pull request, in the words of the summary of a run
export function nextStepOf(decision, { mergesEnabled = true } = {}) {
  if (mergeGivenUp(decision) || (decision.eligible && !mergesEnabled)) {
    return 'A maintainer reviews it';
  }

  if (decision.eligible) {
    return { success: 'Merged by this run, unless it reaches its limit', pending: 'Merged once its tests pass', failure: 'Its author fixes its tests' }[decision.checks.state];
  }

  if (/has the "no auto-merge" label/.test(decision.reason) || LEFT_TO_A_MAINTAINER.some(pattern => pattern.test(decision.reason))) {
    return 'A maintainer reviews it';
  }

  if (/changed while it was being evaluated|could not be completed/.test(decision.reason)) {
    return 'Evaluated again by the next run';
  }

  return 'Its author updates it';
}

function body(...paragraphs) {
  return [ COMMENT_MARKER, ...paragraphs ].join('\n\n');
}

function list(items) {
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0] ?? '';
}

// "the Terms of Service and Privacy Policy of A and the Imprint of B", in the words of a person rather than of the rules
function documentsOf({ services = [] }) {
  const count = services.reduce((total, { types = [] }) => total + Math.max(types.length, 1), 0);
  const names = list(services.map(({ id, types = [] }) => (types.length ? `the ${list(types)} of ${id}` : `the documents of ${id}`)));

  return count > 1
    ? { names, tracked: 'documents we already track', these: 'these documents' }
    : { names, tracked: 'a document we already track', these: 'this document' };
}

// The reasons of the rules name "the pull request", which the comment, written on the pull request, calls "it"
export function reasonOf({ reason }) {
  return reason.replace(/^the pull request /, 'it ');
}

const THANKS = 'Thank you for this contribution!';
const MAINTAINER_REVIEW = 'it needs a review by a maintainer';

function criteriaOf(criteriaUrl) {
  return criteriaUrl ? `[the criteria for an automatic merge](${criteriaUrl})` : 'the criteria for an automatic merge';
}

// Written once the pull request is merged, so that the pull request tells why nobody reviewed it, and that a review is still welcome
export function mergedComment(decision, { runUrl, criteriaUrl }) {
  const documents = documentsOf(decision);

  return body(
    `${THANKS} It was merged automatically, as it meets ${criteriaOf(criteriaUrl)}: it only adjusts how we extract ${documents.names}, ${documents.tracked}, and its tests pass: ${documents.these} can still be fetched and read.`,
    `No one has reviewed it yet, though, and a second look is always welcome: if the next version recorded for ${documents.these} looks wrong, please open an issue or propose a fix in a new pull request.`,
    `[Details of the automatic merge](${runUrl})`,
  );
}

// Returns the body of the comment, or null to leave the pull request as it is. Every pull request that is evaluated is told where it stands, including the one that will be merged
export function commentFor(decision, { criteriaUrl, mergesEnabled = true }) {
  if (!decision.eligible) {
    if (NOT_COMMENTED.some(pattern => pattern.test(decision.reason))) {
      return null;
    }

    if (LEFT_TO_A_MAINTAINER.some(pattern => pattern.test(decision.reason))) {
      return body(
        `${THANKS} It cannot be merged automatically, because ${reasonOf(decision)}: only changes that meet ${criteriaOf(criteriaUrl)} are merged without a review.`,
        `${MAINTAINER_REVIEW[0].toUpperCase()}${MAINTAINER_REVIEW.slice(1)}.`,
      );
    }

    return body(
      `${THANKS} It cannot be merged automatically yet, because ${reasonOf(decision)}.`,
      `Once you update the pull request, it will be checked again at the next run of the automatic merge. If the change cannot be made this way, ${MAINTAINER_REVIEW}.`,
    );
  }

  if (mergeGivenUp(decision)) {
    return body(
      `${THANKS} It meets ${criteriaOf(criteriaUrl)} and its tests pass, but ${MERGE_REFUSED}: the summaries of the runs of the automatic merge tell why.`,
      `${MAINTAINER_REVIEW[0].toUpperCase()}${MAINTAINER_REVIEW.slice(1)}. A new commit on the pull request lets it be tried again.`,
    );
  }

  const documents = documentsOf(decision);
  const meets = `${THANKS} It can be merged automatically, as it meets ${criteriaOf(criteriaUrl)}: it only adjusts how we extract ${documents.names}, ${documents.tracked}.`;

  // Without the App, the merge job does not run: the comment must not promise a merge that nothing will do
  if (!mergesEnabled) {
    return body(`${meets} Automatic merges are off in this collection, though: ${MAINTAINER_REVIEW}.`);
  }

  if (decision.checks.state === 'pending') {
    return body(`${meets} It will be merged once its tests pass.`);
  }

  if (decision.checks.state === 'success') {
    return body(`${meets} Its tests pass: it will be merged by this run of the automatic merge or the next one.`);
  }

  const failing = list(decision.checks.failing.map(({ name, url }) => (url ? `[${name}](${url})` : name)));

  return body(
    `${THANKS} It meets ${criteriaOf(criteriaUrl)}, but its tests do not pass: ${failing}. Their details tell why, for instance that ${documents.these} could not be fetched or read with this change.`,
    `Once you update the pull request, its tests run again, and it will be merged if they pass. If the page cannot be reached from the servers of GitHub, ${MAINTAINER_REVIEW}.`,
  );
}

export async function findComment(github, pullRequestNumber) {
  const comments = await github.list(`/repos/{repository}/issues/${pullRequestNumber}/comments?per_page=100`);

  return comments.find(({ user, body: text }) => user?.login === COMMENT_AUTHOR && text?.startsWith(COMMENT_MARKER));
}

// A single comment per pull request, edited in place: the workflow runs every hour and would otherwise post the same explanation again each time
export async function setComment(github, pullRequestNumber, decide) {
  const existing = await findComment(github, pullRequestNumber);
  const text = decide({ hasComment: Boolean(existing) });

  if (!text || existing?.body === text) {
    return;
  }

  if (existing) {
    await github.patch(`/repos/{repository}/issues/comments/${existing.id}`, { body: text });
  } else {
    await github.post(`/repos/{repository}/issues/${pullRequestNumber}/comments`, { body: text });
  }
}
