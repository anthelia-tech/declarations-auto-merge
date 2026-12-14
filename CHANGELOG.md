# Changelog

All changes that impact users of this workflow are documented in this file, in the [Common Changelog](https://common-changelog.org) format with some additional specifications defined in the CONTRIBUTING file. This codebase adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 1.1.1 - 2026-12-14

_Full changeset and discussions: [#26](https://github.com/anthelia-tech/declarations-auto-merge/pull/26)._

### Fixed

- Name the required tests that are not on a pull request in the summary of the merge job, instead of telling that its tests are running: a misspelled name in `required-checks` no longer reads as tests that never finish

## 1.1.0 - 2026-12-13

_Full changeset and discussions: [#18](https://github.com/anthelia-tech/declarations-auto-merge/pull/18) and [#24](https://github.com/anthelia-tech/declarations-auto-merge/pull/24)._

### Added

- Add a `required-checks` input, the names of the tests that must be on a pull request and pass before it is merged: give it the tests that the protection of `main` requires, such as `validate_schema` and `validate_modified_declarations`

### Changed

- Try a refused merge again within the run and in the next runs, up to three times per commit, then say in the comment and the status of the pull request that a maintainer reviews it: the merge job now sets statuses, which the `statuses: write` permission of the call documented in the README already allows
- Add the hosts of the configuration file of a collection to the default ones instead of replacing them: a collection that copied the default list into its file can keep only its own hosts
- Leave to a maintainer an address that changes on more hosts where anyone can publish, such as policy generators, help centers, storage services and social networks
- Say in the comments, the statuses and the summary that automatic merges are off when no `app-client-id` is given, instead of promising a merge
- Close only the issues linked to a merged pull request whose title names one of the services it changes, and leave the others to a maintainer
- Refuse a new fetch location that is not a string, such as a list, which escaped the checks of a new address
- Refer to the next run of the automatic merge instead of a delay in the comments, since each collection chooses its schedule
- Run the workflow on Node 24

### Fixed

- Fetch the pull requests with the token of the run, so that a private collection can use the workflow

## 1.0.0 - 2026-12-01

_Full changeset and discussions: [#11](https://github.com/anthelia-tech/declarations-auto-merge/pull/11)._

### Added

- Merge automatically, as a GitHub App, the pull requests of an Open Terms Archive collection that only change how documents already tracked are extracted, once the tests of the collection pass
- Comment every pull request the workflow evaluates, to say whether it can be merged automatically and, if not, why and what happens next
- Set an `automatic merge` status on the pull requests that meet the criteria, linking to the failing test if any
- Label the merged pull requests `auto-merged`, and leave those labelled `no auto-merge` to a maintainer
- Summarize each run with the pull requests it looked at and those it merged
- Document in the README how to call the workflow, the settings a collection needs and how to create its GitHub App
