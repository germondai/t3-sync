# Contributing to t3-sync

Thanks for helping improve t3-sync. Issues, small fixes, documentation and thoughtful feature proposals are welcome.

## Getting started

Fork the repository and create a branch from `dev`, the default development branch.

```sh
git clone https://github.com/YOUR_USERNAME/t3-sync.git
cd t3-sync
git switch dev
git switch -c fix/example
bun install --frozen-lockfile
```

Use Bun for development and keep the runtime code compatible with Node.js, Bun and Deno. Prefer the existing modules and focused tests over introducing another runtime-specific dependency.

## Before opening a pull request

```sh
bun run check
bun run typecheck
bun run build:js
T3_SYNC_TEST_ENTRY=lib/cli.js bun test
T3_SYNC_TEST_ENTRY=lib/cli.js node --test tests/cli.test.ts tests/inventory.test.ts
T3_SYNC_TEST_ENTRY=lib/cli.js deno test -A --no-check tests/cli.test.ts tests/inventory.test.ts
```

- Open a pull request against `dev` with a clear description and verification results.
- Keep changes focused and use descriptive commit messages.
- Use synthetic fixtures, not your real session databases or conversations.
- Never include access tokens, private paths, transcript bodies or unredacted synchronization output.
- Preserve the dry-run default, original provider history, database read-only checks and protection of active or used T3 threads.

For an opt-in real-server integration check on macOS, run `T3_SYNC_LIVE_TEST=1 bun test tests/live.test.ts` with the installed T3 CLI available. The test starts its own loopback backend with a temporary home, imports and refreshes synthetic Codex transcripts, checks repeatability and removes a synthetic orphan. It never uses your normal T3 or provider homes.

For bugs, include your operating system, JavaScript runtime, provider/T3 versions, expected behavior and a minimal sanitized reproduction. See [compatibility](docs/compatibility.md) for supported configurations and [SECURITY.md](SECURITY.md) for private security reports.

`main` is reserved for official milestones; publication is a maintainer task. See the [release procedure](docs/release.md).

By submitting a contribution you agree that it is licensed under the project's [MIT license](LICENSE). Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
