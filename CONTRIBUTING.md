# Contributing

## Workflow

1. Create a branch from `main`.
2. Open a pull request against `main`. It carries the changelog entry and every documentation update the change calls for.
3. CI must be green before merging: lint, tests, commit message lint and changelog validation.

Keep the branch history readable: one meaningful commit per logical change.

## Commit messages

Rules enforced by [`.commitlintrc.yaml`](.commitlintrc.yaml) and inspired by [Chris Beams](https://cbea.ms/git-commit/):

- Subject in sentence case, imperative mood, 50 characters max, no trailing period.
- No type prefix such as `feat:` or `fix:`.
- No issue references in the subject.
- Every commit has a body, separated from the subject by a blank line and written in sentence case. It explains what changes and why, never how, in one unwrapped paragraph; the diff already shows the how.
- Do not wrap URLs in the body.
- No `Co-Authored-By` or other trailers.

Check before pushing:

```sh
npm run commit-messages:lint
```

## Changelog

Every pull request updates [`CHANGELOG.md`](CHANGELOG.md). The format is [Common Changelog](https://common-changelog.org) with the additions below, which are exactly what the Open Terms Archive [changelog-action](https://github.com/OpenTermsArchive/changelog-action) validates on each pull request.

Add a temporary heading whose bracketed tag is the release type the change calls for:

```markdown
## Unreleased [patch]
```

Use `[patch]`, `[minor]` or `[major]` following [Semantic Versioning](https://semver.org/spec/v2.0.0.html). A change that requires collections to change their call or their settings, such as a renamed input or label, is `[major]`. Group entries under `### Added`, `### Changed`, `### Removed` or `### Fixed`. Write one entry per line, as a single sentence in the imperative without trailing punctuation, and give adaptation guidance when collections need to do something.

For changes with no impact on collections (refactoring, documentation, tooling), use exactly:

```markdown
## Unreleased [no-release]

_Modifications made in this changeset do not add, remove or alter any behavior, dependency, API or functionality of the software. They only change non-functional parts of the repository, such as the README file or CI workflows._
```

On merge, the release workflow turns the `Unreleased` section into a versioned, dated entry, bumps the version in `package.json`, creates the tag and publishes a GitHub release. For `no-release` changes it only removes the temporary section. Collections pin the commit of a release tag.
