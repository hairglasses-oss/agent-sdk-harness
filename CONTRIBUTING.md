# Contributing

Issues and pull requests go through the repository issue tracker and pull request list.

Before you open a pull request:

1. `npm ci`
2. `npm run typecheck`
3. `npm run lint`
4. `npm test` (offline, needs no API key)

Rules for changes:

- No `any` in `src`. Strict TypeScript stays on.
- A new guard gets a test that shows it catching the bad case and a red-control test that
  disables the guard (see `GUARD_NAMES` in `src/config.ts`) and shows the bad case getting through.
- Tests must not call the network or need credentials. Model behaviour is scripted through
  `ScriptedModel`.
- Keep the code small. If a change needs a new runtime dependency, say why in the pull request.
