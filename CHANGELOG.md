# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package is `private` and is not
published to npm, so a version is a point in this repository's history.

## [0.1.0] - 2026-12-26

First public version.

### Added

- A planner, a pool of workers and a reviewer on the Claude Agent SDK for TypeScript
  (`src/run.ts`). The planner returns at most N items with an acceptance check each; workers run
  items in separate directories; the reviewer judges from the diff alone, and a rejected item goes
  back to the worker once.
- A permission policy as one pure function, `decide` in `src/policy.ts`: a closed tool list per
  role, default deny, file tools scoped to the item directory (symlinks resolved), and shell
  commands only through one argv tool checked against an allowlist.
- A three-way outcome (`done`, `failed`, `unknown`) for every item and every run.
- An append-only JSONL run log and resume after a crash (`src/runlog.ts`).
- Per-run and per-item caps on turns and reported cost (`src/budget.ts`).
- A live client on the SDK `query()` function (`src/sdk-client.ts`) and `npm run demo`.
- A scripted fake model (`src/fake-model.ts`) and an offline test suite with a red control for each
  guard (`test/`, `npm test`).
- `npm run demo:gate`: an offline demo that prints each tool call the gate decided.
- Documents: `docs/threat-model.md`, `docs/adopting.md`, `docs/extending.md`, `docs/sdk-notes.md`,
  `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and a flow diagram in the README.
- A CI workflow (`.github/workflows/ci.yml`) that runs `npm audit --audit-level=high`, typecheck,
  lint and tests, and a Dependabot configuration for npm and GitHub Actions.

### Fixed

- The path gate refuses a symlink that cannot be resolved (dangling or a loop), and refuses a shell
  argument that is a symlink out of the item directory.
- A role that `toolsFor` does not name gets no tools. It used to get the full worker list. Adding a
  role to the `Role` union without a branch in `toolsFor` now fails `npm run typecheck`.
- With path scoping on, a tool that is on a role list but has no `PATH_KEYS` entry and is not in
  `PATH_FREE` is denied ("has no path rule"). It used to be allowed with no path check.
- A `Grep` glob that is absolute, contains `..`, or is not a string is refused, as a `Glob` pattern
  already was.

[0.1.0]: https://github.com/hairglasses-oss/agent-sdk-harness/releases/tag/v0.1.0
