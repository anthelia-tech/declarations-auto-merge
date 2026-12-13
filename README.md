# Declarations auto-merge

A reusable GitHub Actions workflow for [Open Terms Archive](https://opentermsarchive.org) collections. It merges, without waiting for a reviewer, the pull requests that only fix how a collection extracts documents it already tracks. It leaves every other pull request to a maintainer, as before, with a comment that says why.

Websites change their pages, and a collection then stops recording some of their terms until someone updates where to find them. Such a fix is often a single selector, quick to write and to check, yet it waits for a maintainer like any other change, sometimes for days, while new versions of the document go unrecorded. This workflow merges these fixes at its next run once the tests of the collection have fetched and read the document with the fix, and leaves maintainers the changes that need their judgment.

## What is merged

A pull request is merged only when all of these hold:

- it changes nothing but the `declarations/<service>.json` files of services that already exist and their `declarations/<service>.history.json` files: no new service, no filter, no deletion, no other file;
- in a declaration, it changes only how documents are extracted: their selectors (`select`, `remove`, `executeClientScripts`) or their address, the `fetch` location, on the same host. It never changes the name of the service nor the list of its terms types;
- each modified terms declaration gets exactly one new history entry, added last, equal to the previous declaration, with a `validUntil` date in the past and after the previous entries;
- a new address uses `https`, a public domain name in canonical form, no IP address, port or credentials, and no host where anyone can publish (see [Configuration](#configuration));
- it is not a draft, targets `main`, has neither the `no auto-merge` label nor the native auto-merge of GitHub enabled, and none of its files changed on `main` since it branched off;
- all the tests of the collection on the pull request pass, such as `validate_schema` and `validate_modified_declarations`, which fetches and reads the modified documents, and every test named in the `required-checks` [input](#inputs) is among them. A pull request without any test yet, or without one of the required tests, such as one from a fork whose workflows wait for the approval of a maintainer, is not merged.

For example, the page of the Terms of Service of a service moved its content, and a contributor updates the selector in `declarations/Example.json`:

```diff
 {
   "name": "Example",
   "terms": {
     "Terms of Service": {
       "fetch": "https://example.com/terms",
-      "select": ".legal-content"
+      "select": "main article"
     }
   }
 }
```

and keeps the former declaration in `declarations/Example.history.json`, valid until the page changed, so that the versions recorded before can still be read:

```diff
 {
+  "Terms of Service": [
+    {
+      "fetch": "https://example.com/terms",
+      "select": ".legal-content",
+      "validUntil": "2026-11-28T00:00:00Z"
+    }
+  ]
 }
```

At its next run, the workflow comments on the pull request:

> Thank you for this contribution! It can be merged automatically, as it meets the criteria for an automatic merge: it only adjusts how we extract the Terms of Service of Example, a document we already track. Its tests pass: it will be merged by this run of the automatic merge or the next one.

## What is not merged

A pull request that is not merged automatically stays open: the workflow never closes one, and maintainers review and merge it like any other, as the collection decides.

The workflow checks the reasons below in this order, and gives only the first one met. The comment on the pull request and the summary of the run quote it as written here, with "it" in place of "the pull request". When its tests do not pass, the comment names the failing ones. The reasons of the last part, met just before merging, only appear in the summary of the merge job, except the last one, which the comment and the status also give.

The last column tells whether the workflow can still merge the pull request:

- **No**: the change is outside the criteria for an automatic merge, whatever is updated. The comment says that it needs a review by a maintainer;
- **Once …**: what stops it can be lifted, by the step named. The comment says what stops it, and each run evaluates the pull request again. Whether its author updates it or a maintainer reviews it as it is remains up to the collection;
- **By the next run**: the refusal says nothing about the change, which the next run evaluates as if for the first time.

Drafts, pull requests with the `no auto-merge` label and those evaluated again by the next run get no new comment.

The examples change `declarations/Example.json` and `declarations/Example.history.json`, where the Terms of Service of Example are fetched from `https://example.com/terms`, with the default [configuration](#configuration).

| Reason | Example | Can still be merged automatically? |
|---|---|---|
| **State of the pull request** | | |
| the pull request is a draft | A pull request opened as a draft | Once ready for review |
| the pull request does not target main | A pull request into a `staging` branch | Once updated |
| the pull request has the "no auto-merge" label | A maintainer puts the label on it | Once the label is removed |
| native auto-merge is enabled on the pull request | Someone clicked *Enable auto-merge* on the pull request | Once native auto-merge is disabled |
| the pull request changed while it was being evaluated | A commit is pushed while the workflow runs | By the next run |
| the evaluation could not be completed | An error of Git or of the GitHub API | By the next run |
| **Files** | | |
| the pull request changes nothing | The changes of the branch were reverted | Once updated |
| the pull request changes too many files | 11 files changed, for a limit of 10 | Once updated |
| the pull request changes something else than JSON files in the declarations directory | `README.md`, `declarations/Example.filters.js` or `declarations/archive/Example.json` changes | No |
| the pull request deletes a file | `declarations/Example.history.json` is deleted | No |
| the pull request changes something that is not a regular file | `declarations/Example.json` becomes executable or a symbolic link | No |
| the pull request adds a new service | `declarations/NewService.json` is added | No |
| a changed file has also changed on main since the pull request branched off: rebase it | Another pull request changed `declarations/Example.json` on `main` | Once rebased |
| a history file changes while its declaration does not | Only `declarations/Example.history.json` changes | Once updated |
| a declaration changes while its history file does not | Only `declarations/Example.json` changes | Once updated |
| a file is too large | `declarations/Example.json` weighs more than 200 kB | Once updated |
| **Format of the files** | | |
| a file starts with a byte order mark | The file was saved as "UTF-8 with BOM" | Once updated |
| a file is not valid UTF-8 | The file was saved in Latin-1 with an accented letter | Once updated |
| a file is not valid JSON | `"select": "main article",}` | Once updated |
| a file is nested too deeply | More than 32 nested objects or arrays | Once updated |
| a file holds the same key twice in one object | `{ "select": ".legal", "select": "main" }` | Once updated |
| a file holds a "\_\_proto\_\_" key | `{ "__proto__": { "select": "main" } }` | Once updated |
| **Declaration** | | |
| a declaration has no terms | The `terms` object is removed from `declarations/Example.json` | Once updated |
| the pull request changes more than the terms of a service, such as its name | `"name": "Example"` becomes `"name": "Example Inc."` | No |
| the pull request adds or removes terms types | A `Privacy Policy` is added to the terms of Example | No |
| the pull request changes more than the selectors of a document or its address on the same website | A `filter` is added, or `https://example.com/terms` becomes `https://www.example.com/terms` | No |
| a declaration file changes without changing any terms | Only the indentation or the order of the keys changes | Once updated |
| a declaration combines too many documents | A `combine` of more than 20 documents | Once updated |
| **New address** | | |
| a fetch location is too long | An address of more than 2,048 characters | Once updated |
| a fetch location is not a valid URL | `"fetch": [ "https://example.com/legal" ]`, a list instead of an address | Once updated |
| a fetch location does not use https | `http://example.com/terms` | Once updated |
| a fetch location holds credentials | `https://user:secret@example.com/terms` | Once updated |
| a fetch location sets a port | `https://example.com:8443/terms` | Once updated |
| a fetch location is not in canonical form | `https://Example.com/terms` or `https://example.com/legal terms` | Once updated |
| a fetch location targets an IP address | `https://203.0.113.7/legal`, when the document was fetched from `https://203.0.113.7/terms` | Once updated |
| a fetch location targets a host that is not a public domain name | `https://intranet/legal`, when the document was fetched from `https://intranet/terms` | Once updated |
| a fetch location uses an internationalized host name | `https://xn--bcher-kva.example/legal`, when the document was fetched from `https://xn--bcher-kva.example/terms` | Once updated |
| a fetch location changes on a host where anyone can publish | `https://github.com/example/legal/blob/main/terms.md` becomes `https://github.com/example/legal/blob/main/tos.md` | No |
| **History** | | |
| a history file is not an object | `declarations/Example.history.json` holds `[]` | Once updated |
| a history file adds terms that the declaration does not have | An entry for a `Privacy Policy` that Example does not track | Once updated |
| a history file drops existing entries | An entry already on `main` is removed | Once updated |
| a history file changes or moves existing entries | The `validUntil` date of an earlier entry is corrected | Once updated |
| a history file gains an entry for terms whose declaration is unchanged | A new entry for the Privacy Policy, while only the Terms of Service change | Once updated |
| each modified terms declaration needs exactly one new history entry, added last | The selector changes without a new entry, or with two | Once updated |
| a history entry is not an object | The new entry is `".legal-content"` | Once updated |
| a new history entry differs from the declaration it replaces | The new entry has `"select": ".legal"` while the declaration on `main` has `".legal-content"` | Once updated |
| a new history entry has no valid "validUntil" date | `"validUntil": "2026-11-28"`, without a time | Once updated |
| a new history entry is valid until a date in the future | `"validUntil": "2099-01-01T00:00:00Z"` | Once updated |
| a new history entry is not more recent than the existing ones | `"validUntil": "2025-01-01T00:00:00Z"`, while the last entry ends on `2026-03-01T00:00:00Z` | Once updated |
| **Tests of the collection** | | |
| its tests do not pass | `validate_modified_declarations` fails: the selector matches nothing on the page | Once its tests pass |
| its tests are running | `validate_modified_declarations` has not finished or has not started yet, as when the workflows of a fork wait for the approval of a maintainer, or a test named in `required-checks` is not on the pull request at all, as when the name is misspelled: the summary of the run names the tests it waits for | Once its tests pass |
| **Merge** | | |
| this run reached its limit of merges | A third pull request can be merged, for a `merge-limit` of 2 | By the next run |
| it changed since it was evaluated | A commit is pushed, or an earlier merge of the run changed the same file on `main` | By the next run |
| its tests changed since it was evaluated | A test is run again and fails between the evaluation and the merge | By the next run |
| it could not be checked again | The GitHub API does not answer just before the merge | By the next run |
| GitHub refused the merge, attempt 1 of 3 | An earlier merge of the run moved `main` and GitHub has not yet computed again whether the pull request can be merged, or the protection of `main` requires a test that is missing on the pull request | By the next run, which tries again |
| GitHub refused to merge it 3 times | GitHub refused the merge of this commit at three runs | Once a new commit is pushed |

## How it works

The workflow runs three jobs:

1. **evaluate** reads every open pull request from Git objects, without checking it out or running any of its code, applies the rules of `src/gate.js`, and reads the tests of the collection on the pull requests that the rules accept. It does not validate the declarations itself: the tests of the collection already do, on each pull request, and decide its merge anyway through the protection of `main`;
2. **report** writes a single comment on each pull request it evaluates, edited in place on later runs, that tells where it stands: why it is not merged, or that it will be. On the pull requests whose state and files the rules accept, unless they change more than how documents are extracted, it also sets an `automatic merge` status, whose *Details* link leads to the failing test if any;
3. **merge** evaluates each pull request and reads its tests again just before merging it, then approves it and squash-merges it as a GitHub App, with a title and a message written by the workflow. A merge that GitHub cannot do yet is tried again a few seconds later; a refused merge dismisses the approval, and a commit is tried by at most three runs before the comment and the status of the pull request leave it to a maintainer. It closes the issues the pull request fixes whose title names one of the services it changes, as the issues the tracking opens do, and leaves the others to a maintainer, since the description of the pull request is not reviewed. It labels the pull request `auto-merged`, and replaces its comment with one that says it was merged because it meets the criteria above, without a review by a person, which remains welcome.

The jobs only run on `main`: run by hand from another branch, the workflow skips all three, so a change of its call or of its inputs can only be tried once it is on `main`.

The scripts are always checked out at the commit of the workflow that runs (`job.workflow_sha`), so pinning the workflow pins the rules as well.

## Use in a collection

The workflow relies on the settings below, without which it could merge what a maintainer should review. Replace `ORGANIZATION` and `COLLECTION` with the names of the organization and of the collection on GitHub. On a private repository, branch protection and environments require a paid GitHub plan; the workflow fetches the pull requests with the token of the run.

A collection chooses when the workflow runs, through the `schedule` of its own workflow, and sets its [inputs](#inputs): the App, the tests a pull request needs, the number of merges per run and a [configuration](#configuration) file, which lists the hosts where anyone can publish and sets the limits. Everything else is fixed: the rules of [What is merged](#what-is-merged), the `main` branch, the `auto-merge` environment and its `AUTO_MERGE_APP_PRIVATE_KEY` secret, the `no auto-merge` and `auto-merged` labels, the `automatic merge` status and the squash merge. A collection whose default branch is not `main` cannot use the workflow.

### Create the App

Each organization creates its own App once, for all its collections: whoever holds the private key of a GitHub App can act on every installation of that App, so an App shared with another organization would give its holders the same rights on the collection. The workflow only takes a client ID and a key, and the App holds no logic: updating the workflow never requires a change to the App. Anthelia uses its own App, [Anthelia Declarations Auto Merge](https://github.com/apps/anthelia-declarations-auto-merge), which approves and merges as `anthelia-declarations-auto-merge[bot]`.

1. **Register the App.** Open this address, after replacing `ORGANIZATION` twice with the name of the organization on GitHub. It fills in the form with the settings the workflow needs: Contents and Pull requests in write, nothing else, and no webhook.

   ```
   https://github.com/organizations/ORGANIZATION/settings/apps/new?name=ORGANIZATION%20Declarations%20Auto%20Merge&description=Approves%20and%20merges%20the%20pull%20requests%20that%20the%20declarations-auto-merge%20workflow%20accepts.&url=https%3A%2F%2Fgithub.com%2Fanthelia-tech%2Fdeclarations-auto-merge&public=false&webhook_active=false&contents=write&pull_requests=write
   ```

   The name must be unique on GitHub. `public=false` keeps the App installable by the organization only; set `public=true` to install it on repositories of other accounts too. Check the form, then click *Create GitHub App*.
2. **Note the client ID**, shown on the *General* page of the App. It is not a secret.
3. **Generate a private key**, under *Credentials*, in the *Key pairs* tab. Store the downloaded `.pem` file in a password manager, along with the client ID and the list of collections where the key is set.
4. **Install the App**, under *Install App*, on the organization, with *Only select repositories* and the collections that merge automatically.

To change the key later, generate a new one, set it in every collection, then delete the former one under *Key pairs*.

### Set up the collection

Follow these steps in order:

1. **Store the key and the client ID of the App.** Under *Settings*, *Environments*, create an `auto-merge` environment restricted to the `main` branch, then:

   ```sh
   gh secret set AUTO_MERGE_APP_PRIVATE_KEY --env auto-merge --repo ORGANIZATION/COLLECTION < path/to/key.pem
   gh variable set AUTO_MERGE_APP_CLIENT_ID --repo ORGANIZATION/COLLECTION --body CLIENT_ID
   ```

   The key only exists in that environment, which only a run on `main` can use. Once it is stored in every collection, delete the `.pem` file.
2. **Protect `main`.** Require one approving review from a code owner, dismiss stale approvals when new commits are pushed, and require the tests of the collection, such as `validate_schema` and `validate_modified_declarations`. Give the same names in the `required-checks` input of the workflow, below.
3. **Own everything but the declarations** in `.github/CODEOWNERS`, so that the approval of the App is enough for those files only. Filters are code and stay owned:

   ```
   * @ORGANIZATION/maintainers
   /declarations/*.json
   ```

   The second line, without any owner, leaves the declarations and their history files without code owners.
4. **Allow squash merging**, under *Settings*, *General*.
5. **Create the two labels** of the workflow: `no auto-merge`, which a maintainer puts on a pull request to have it reviewed by a person even though it meets the criteria, and `auto-merged`, which the workflow puts on the pull requests it merges, so that they can be found and reviewed later.

   ```sh
   gh label create "no auto-merge" --repo ORGANIZATION/COLLECTION --description "Reviewed by a person, even if it meets the criteria for an automatic merge"
   gh label create "auto-merged" --repo ORGANIZATION/COLLECTION --description "Merged automatically, without a review by a person"
   ```

6. **Add the workflow** in `.github/workflows/auto-merge.yml`, with the full commit SHA of the [latest release](https://github.com/anthelia-tech/declarations-auto-merge/releases/latest) (see [Pin a version](#pin-a-version)):

   ```yaml
   name: Auto-merge
   run-name: Automatic merge of the open pull requests

   on:
     schedule:
       - cron: '23 * * * *'
     workflow_dispatch:

   concurrency:
     group: auto-merge
     cancel-in-progress: false

   jobs:
     auto-merge:
       permissions:
         contents: read
         checks: read
         statuses: write
         pull-requests: write
         issues: write
       uses: anthelia-tech/declarations-auto-merge/.github/workflows/auto-merge.yml@<full commit SHA> # vX.Y.Z
       with:
         app-client-id: ${{ vars.AUTO_MERGE_APP_CLIENT_ID }}
         required-checks: |
           validate_schema
           validate_modified_declarations
       secrets:
         AUTO_MERGE_APP_PRIVATE_KEY: ${{ secrets.AUTO_MERGE_APP_PRIVATE_KEY }}
   ```

   The `cron` sets how often the workflow runs: every hour here. The comments name no delay, only the next run, so that they hold whatever the collection chooses. The caller has to pass the secret, as above: a secret that is not passed is an empty string, which the merge job refuses. `required-checks` names the jobs of the tests of the collection as GitHub shows them on a pull request, such as `validate_schema`, or `test / validate_schema` for a job of a workflow that another one calls.

### Inputs

| Input | Default | Description |
|---|---|---|
| `app-client-id` | none | Client ID of the App. Without it, nothing is merged: pull requests are only evaluated and commented, and the comments say that automatic merges are off and that a maintainer reviews them. |
| `required-checks` | none | Names of the tests that must be on a pull request and pass before it is merged, one per line or separated by commas, such as those the protection of `main` requires. Without it, any test that passes counts, and only the protection of `main` stops a pull request whose required tests have not run yet: the run then warns. |
| `merge-limit` | `2` | Maximum number of pull requests merged in one run. |
| `config` | `src/config.json` of this repository | Path, in the collection, of a file that adds to the default configuration: see [Configuration](#configuration). |

### Configuration

The default configuration, [`src/config.json`](src/config.json), lists the hosts where anyone can publish, such as `github.com`, a policy generator such as `iubenda.com` or a storage service such as `googleapis.com`: on these hosts and their subdomains, an address cannot change automatically, since the new address could lead to a page written by the author of the pull request, which the tests would fetch and read without fault. A collection can add to it with its own file, such as `.github/auto-merge.json`:

```json
{
  "sharedHosts": [ "wiki.example.org" ],
  "limits": { "files": 20 }
}
```

and give its path, from the root of the collection, in the `config` input of its workflow:

```yaml
    with:
      app-client-id: ${{ vars.AUTO_MERGE_APP_CLIENT_ID }}
      config: .github/auto-merge.json
```

The workflow reads the file on `main`, so a pull request cannot change the configuration that applies to it. A pull request that changes the file is never merged automatically, as it is outside the declarations directory.

Its `sharedHosts` join the default ones, which a collection cannot remove: a pull request that changes an address on one of them is left to a maintainer. A limit left out keeps its default value:

| Limit | Default | What it bounds |
|---|---|---|
| `files` | `10` | Number of files a pull request changes |
| `fileBytes` | `200000` | Size of each changed file, in bytes |
| `depth` | `32` | Nesting of objects and arrays in a file |
| `urlLength` | `2048` | Length of a new address, in characters |
| `combine` | `20` | Number of documents combined in one terms declaration |

### Pin a version

**Pin the workflow to the full commit SHA of a release**, with its version in a comment as above, never to a branch or a tag.

The collection passes the private key of its App to this workflow, and the workflow approves and merges with it: whoever can change the code that the collection runs can merge anything into it, or read the key. A branch or a tag designates whatever commit it points to when the collection runs, and anyone who can write to this repository can make it point elsewhere. A commit SHA designates a fixed content: a change to this repository becomes another commit, which the collection only runs once it updates the SHA through a pull request it reviews. The collection then depends only on what it has read, not on the settings or the accounts of this repository.

To find the commit of a release:

```sh
gh api repos/anthelia-tech/declarations-auto-merge/commits/v1.0.0 --jq .sha
```

Before updating, read in [`CHANGELOG.md`](CHANGELOG.md) what changed and whether the collection has to adapt: a major version always says what to change. Dependabot can open these pull requests, updating the SHA and the version in its comment together:

```yaml
# .github/dependabot.yml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
```

## Questions

**Why was a pull request not merged?** Its comment says why, and what happens next: [What is not merged](#what-is-not-merged) lists every reason, with an example. The *Details* link of its `automatic merge` status leads to the failing test, if any, and the summary of each run lists the pull requests the workflow looked at, with the outcome for each.

**How to have a pull request reviewed by a person?** Put the `no auto-merge` label on it. Remove the label to let the workflow merge it again.

**How to review what was merged?** Search the pull requests of the collection with `is:pr label:auto-merged`. The comment of each one links to the run that merged it.

**What if a merged fix is wrong?** The tests show that the document can still be fetched and read, not that the selector picks the right part of the page. Fix it in a new pull request, as for any other change: the next version recorded for the document shows the result.

**How to stop the workflow?** Disable the *Auto-merge* workflow, under the *Actions* tab of the collection. Cancelling a run stops its merges. Removing the `app-client-id` input keeps the comments, but merges nothing.

## Development

```sh
npm run lint
npm test
```

The code follows the ESLint rules of the other repositories of Anthelia, in [`eslint.config.js`](eslint.config.js), without those of TypeScript and React. `npm run lint:fix` fixes most of what they find.

[`CONTRIBUTING.md`](CONTRIBUTING.md) describes the rules of commit messages and of the changelog. Each merged pull request that changes the behavior of the workflow publishes a release, listed in [`CHANGELOG.md`](CHANGELOG.md) and on the releases page.

The release workflow needs two settings of this repository:

- **A `release` environment**, under *Settings*, *Environments*, restricted to the `main` branch, which holds the `RELEASE_BOT_GITHUB_TOKEN` secret: the token of the bot, an administrator of this repository, which pushes the release commit and tag to `main` past its protection. A workflow pushed on another branch cannot read it.
- **An Actions policy that allows `pull_request_target`**, under *Settings*, *Actions*, *Policies*, targeting only `.github/workflows/release.yml`. GitHub blocks this event by default on public repositories, which makes the release fail at startup. The workflow runs only for a merged pull request and checks out `main`, never the code of the pull request.

A release that failed at startup cannot be run again: the next merged pull request publishes it, since the `Unreleased` section stays in the changelog until a release runs.

The history of this repository comes from [OpenTermsArchive/sandbox-declarations](https://github.com/OpenTermsArchive/sandbox-declarations), where the workflow was first written: the pull request numbers in the older commit messages refer to that repository.

## License

[EUPL-1.2](LICENSE)
