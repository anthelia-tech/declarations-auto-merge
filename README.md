# Declarations auto-merge

A reusable GitHub Actions workflow that merges, without a reviewer, the pull requests that only fix how an [Open Terms Archive](https://opentermsarchive.org) collection extracts documents it already tracks. Every other pull request is left to a maintainer, as before, with a comment that says why.

Websites change their pages, and a collection then stops recording some of their terms until someone updates where to find them. Such a fix is often a single selector, quick to write and to check, yet it waits for a maintainer like any other change, sometimes for days, while new versions of the document go unrecorded. This workflow merges these fixes within hours, once the tests of the collection have fetched and read the document with the fix, and leaves maintainers the changes that need their judgment.

## What is merged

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

Within the hour, the workflow comments on the pull request:

> Thank you for this contribution! It can be merged automatically, as it meets the criteria for an automatic merge: it only adjusts how we extract the Terms of Service of Example, a document we already track. Its tests pass: it will be merged within the next hours.

A pull request is merged only when all of these hold:

- it changes, for services that already exist, nothing but their `declarations/<service>.json` files and the matching `declarations/<service>.history.json` files: no new service, no filter, no deletion, no other file;
- in a declaration, it changes only the selectors of documents (`select`, `remove`, `executeClientScripts`) or their address on the same host, never the name of the service nor the list of its terms types;
- each modified terms declaration gets exactly one new history entry, added last, equal to the previous declaration, with a `validUntil` date in the past and after the previous entries;
- a new address uses `https`, a public domain name in canonical form, no IP address, port or credentials, and no host where anyone can publish (see `src/config.json`);
- it is not a draft, targets `main`, does not have the `no auto-merge` label, and none of its files changed on `main` since it branched off;
- all the tests of the collection on the pull request pass, such as `lint` and `validate_modified_declarations`, which fetches and reads the modified documents. A pull request without any test yet, such as one from a fork whose workflows wait for the approval of a maintainer, is not merged.

## How it works

The workflow runs three jobs:

1. **evaluate** reads every open pull request from Git objects, without checking it out nor running any of its code, applies the rules of `src/gate.js`, and reads the tests of the collection on the pull requests that the rules accept. It does not validate the declarations itself: the tests of the collection already do, on each pull request, and decide its merge anyway through the protection of `main`;
2. **report** sets an `automatic merge` status, whose *Details* link leads to the failing test if any, and a single comment on each pull request, edited in place on later runs, that tells where it stands: why it is left to a maintainer or to its author, or that it will be merged;
3. **merge** evaluates each pull request and reads its tests again just before merging it, then approves it and squash-merges it as a GitHub App, with a title and a message written by the workflow. It closes the issues the pull request fixes, labels it `auto-merged`, and replaces its comment with one that says it was merged because it meets the criteria above, without a review by a person, which remains useful.

The scripts are always checked out at the commit of the workflow that runs (`job.workflow_sha`), so pinning the workflow pins the rules as well.

## Use in a collection

The workflow relies on the settings below, without which it could merge what a maintainer should review. Follow these steps in order, replacing `ORGANIZATION` and `COLLECTION` with the names of the organization and of the collection on GitHub. On a private repository, branch protection and environments require a paid GitHub plan.

1. **Create the App** of the organization, once for all its collections: see [Create the App](#create-the-app). Anthelia uses its own App, [Anthelia Declarations Auto Merge](https://github.com/apps/anthelia-declarations-auto-merge), which approves and merges as `anthelia-declarations-auto-merge[bot]`.
2. **Store the key and the client ID of the App in the collection.** Under *Settings*, *Environments*, create an `auto-merge` environment restricted to the `main` branch, then:

   ```sh
   gh secret set AUTO_MERGE_APP_PRIVATE_KEY --env auto-merge --repo ORGANIZATION/COLLECTION < path/to/key.pem
   gh variable set AUTO_MERGE_APP_CLIENT_ID --repo ORGANIZATION/COLLECTION --body CLIENT_ID
   ```

   The key only exists in that environment, which only a run on `main` can use.
3. **Protect `main`.** Require one approving review from a code owner, dismiss stale approvals when new commits are pushed, and require the tests of the collection, such as `validate_modified_declarations` and `validate_schema`.
4. **Own everything but the declarations** in `.github/CODEOWNERS`, so that the approval of the App is enough for those files only. Filters are code and stay owned:

   ```
   * @ORGANIZATION/maintainers
   /declarations/*.json
   ```

   The second line, without any owner, leaves the declarations and their history files without code owners.
5. **Allow squash merging**, under *Settings*, *General*, and **create the two labels** of the workflow: `no auto-merge`, which a maintainer puts on a pull request to have it reviewed by a person even though it meets the criteria, and `auto-merged`, which the workflow puts on the pull requests it merges, so that they can be found and reviewed later.

   ```sh
   gh label create "no auto-merge" --repo ORGANIZATION/COLLECTION --description "Reviewed by a person, even if it meets the criteria for an automatic merge"
   gh label create "auto-merged" --repo ORGANIZATION/COLLECTION --description "Merged automatically, without a review by a person"
   ```

6. **Add the workflow** in `.github/workflows/auto-merge.yml`, with the full commit SHA of the [latest release](https://github.com/anthelia-tech/declarations-auto-merge/releases/latest), as explained in [Pin a version](#pin-a-version):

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
       secrets:
         AUTO_MERGE_APP_PRIVATE_KEY: ${{ secrets.AUTO_MERGE_APP_PRIVATE_KEY }}
   ```

   The caller has to pass the secret, as above: a secret that is not passed is an empty string, which the merge job refuses.

The workflow takes these inputs:

| Input | Default | Description |
|---|---|---|
| `app-client-id` | none | Client ID of the App. Without it, nothing is merged: pull requests are only evaluated and commented. |
| `merge-limit` | `2` | Maximum number of pull requests merged in one run. |
| `config` | `src/config.json` of this repository | Path, in the collection, of a file that replaces it: the hosts where anyone can publish, and limits such as the number and the size of the files. |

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

### Create the App

Each organization that runs collections creates its own App once. The workflow only takes a client ID and a key, and the App holds no logic: updating the workflow never requires a change to the App.

1. **Register the App.** Open this address, after replacing `ORGANIZATION` twice with the name of the organization on GitHub. It fills in the form with the settings the workflow needs: Contents and Pull requests in write, nothing else, and no webhook.

   ```
   https://github.com/organizations/ORGANIZATION/settings/apps/new?name=ORGANIZATION%20Declarations%20Auto%20Merge&description=Approves%20and%20merges%20the%20pull%20requests%20that%20the%20declarations-auto-merge%20workflow%20accepts.&url=https%3A%2F%2Fgithub.com%2Fanthelia-tech%2Fdeclarations-auto-merge&public=false&webhook_active=false&contents=write&pull_requests=write
   ```

   The name must be unique on GitHub. `public=false` keeps the App installable by the organization only; set `public=true` to install it on repositories of other accounts too. Check the form, then click *Create GitHub App*.
2. **Note the client ID**, shown on the *General* page of the App. It is not a secret.
3. **Generate a private key**, under *Credentials*, in the *Key pairs* tab. Store the downloaded `.pem` file in a password manager, along with the client ID and the list of collections where the key is set.
4. **Install the App**, under *Install App*, on the organization, with *Only select repositories* and the collections that merge automatically.

Once the key is stored in each collection, as in the second step above, delete the `.pem` file. To change the key, generate a new one, set it in every collection, then delete the former one under *Key pairs*.

### About the key of the App

Whoever holds the private key of a GitHub App can act on every installation of that App. A collection that uses an App shared with other organizations gives its holders the same rights on its own repository: that is why each organization creates its own App.

## Questions

**Why was a pull request not merged?** Its comment says why, and what happens next. The *Details* link of its `automatic merge` status leads to the failing test, if any, and the summary of each run lists the pull requests the workflow looked at, with the outcome for each.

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

The history of this repository comes from [OpenTermsArchive/sandbox-declarations](https://github.com/OpenTermsArchive/sandbox-declarations), where the workflow was first written: the pull request numbers in the older commit messages refer to that repository.

## License

[EUPL-1.2](LICENSE)
