# Release procedure

New work targets `dev`. The `main` branch is for official releases. CI verifies changes only.

1. Review runtime security advisories and audit dependencies. Use stable, patched Bun for the build. Run `bun install --frozen-lockfile`, `bun run check`, `bun run typecheck` and the cross-runtime tests in [CONTRIBUTING.md](../CONTRIBUTING.md).
2. Run the isolated backend integration test (`T3_SYNC_LIVE_TEST=1 bun test tests/live.test.ts`) and read-only native and ACP smoke checks. Never apply against real sessions for verification.
3. Run `bun run pack:check` and create the npm package with `bun pm pack --ignore-scripts`. Verify its contents and install the tarball with Node.js, Bun and Deno. Check the npm global command on each supported platform.
4. Keep the version and changelog in sync. Review the publish allowlist and exclude local data, personal paths, credentials and logs.
5. Open the approved release PR to `main` and confirm CI passes on the resulting commit.
6. After release publication is approved, tag that exact commit, publish the verified npm tarball and create the GitHub Release with release notes and optionally the identical tarball and its checksum. Native standalone binaries are no longer distributed.

## npm registry

The package contains architecture-independent JavaScript. It exposes a standard Node.js executable and uses an explicit publish allowlist. The installed package does not require Bun.

Publish only after approval, using `npm publish <verified-tarball> --access public`. Verify the registry's version, dist-tag and package checksum before reporting success.

Users can run it with `npx t3-sync`, `bunx --bun t3-sync` or `deno run -A npm:t3-sync`. See the README for global installation and runtime compatibility.
