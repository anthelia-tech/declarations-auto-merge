# Changelog

All changes that impact users of this workflow are documented in this file, in the [Common Changelog](https://common-changelog.org) format with some additional specifications defined in the CONTRIBUTING file. This codebase adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased [no-release]

_Modifications made in this changeset do not add, remove or alter any behavior, dependency, API or functionality of the software. They only change non-functional parts of the repository, such as the README file or CI workflows._

## 1.0.0 - 2026-12-01

_Full changeset and discussions: [#11](https://github.com/anthelia-tech/declarations-auto-merge/pull/11)._

### Added

- Merge automatically, as a GitHub App, the pull requests of an Open Terms Archive collection that only change how documents already tracked are extracted, once the tests of the collection pass
- Comment every pull request the workflow evaluates, to say whether it can be merged automatically and, if not, why and what happens next
- Set an `automatic merge` status on the pull requests that meet the criteria, linking to the failing test if any
- Label the merged pull requests `auto-merged`, and leave those labelled `no auto-merge` to a maintainer
- Summarize each run with the pull requests it looked at and those it merged
- Document in the README how to call the workflow, the settings a collection needs and how to create its GitHub App
