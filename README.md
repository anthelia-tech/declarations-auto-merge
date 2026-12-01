# Declarations auto-merge

A reusable GitHub Actions workflow that merges, without a reviewer, the pull requests that only fix how an [Open Terms Archive](https://opentermsarchive.org) collection extracts documents it already tracks. Every other pull request is left to a maintainer, as before, with a comment that says why.

## What is merged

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

Add `.github/workflows/auto-merge.yml` to the collection:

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

Inputs: `app-client-id` (without it, nothing is merged: pull requests are only evaluated and commented), `merge-limit` (default 2), `config` (path in the collection of a file that replaces `src/config.json`).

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

### Settings of the collection

The workflow relies on these settings, without which it could merge what a maintainer should review:

- **A GitHub App** with the Contents and Pull requests permissions in write, installed on the collection: see [Create the App](#create-the-app). Its client ID goes in the `AUTO_MERGE_APP_CLIENT_ID` variable. Anthelia uses its own App, [Anthelia Declarations Auto Merge](https://github.com/apps/anthelia-declarations-auto-merge), which then approves and merges as `anthelia-declarations-auto-merge[bot]`.
- **An `auto-merge` environment** restricted to the `main` branch, holding the private key of the App in the `AUTO_MERGE_APP_PRIVATE_KEY` secret. The caller still has to pass the secret, as above: a secret that is not passed is an empty string, which the merge job refuses.
- **A protection of `main`** that requires one approving review from a code owner, dismisses stale approvals, and requires the tests of the collection (such as `validate_modified_declarations` and `validate_schema`).
- **A `CODEOWNERS` file** that owns everything except `/declarations/*.json`, so that the approval of the App is enough for those files only. Filters are code and stay owned.
- **Squash merging** allowed.
- **Two labels**: `no auto-merge`, which a maintainer puts on a pull request to have it reviewed by a person even though it meets the criteria, and `auto-merged`, which the workflow puts on the pull requests it merges, so that they can be found and reviewed later.

On a private repository, branch protection and environments require a paid GitHub plan.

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
5. **Set the key and the client ID in each collection**, after creating its `auto-merge` environment restricted to the `main` branch:

   ```sh
   gh secret set AUTO_MERGE_APP_PRIVATE_KEY --env auto-merge --repo ORGANIZATION/COLLECTION < path/to/key.pem
   gh variable set AUTO_MERGE_APP_CLIENT_ID --repo ORGANIZATION/COLLECTION --body CLIENT_ID
   ```

   Then delete the `.pem` file.

To change the key, generate a new one, set it in every collection, then delete the former one under *Key pairs*.

### About the key of the App

Whoever holds the private key of a GitHub App can act on every installation of that App. A collection that uses an App shared with other organizations gives its holders the same rights on its own repository: that is why each organization creates its own App.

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
