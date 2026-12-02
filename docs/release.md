# Release procedure

The default branch is `dev`, where new features, fixes and version preparation happen. `main` is for stable milestones and official releases. Neither pushing source code nor merging a branch publishes a release. CI verifies changes only.

1. Review the current runtime security advisories and dependency audit. Use a current stable, patched Bun to build the standalone executable. Run `bun install --frozen-lockfile`, `bun run check`, `bun run typecheck` and `bun test`.
2. Run read-only native and project-scoped ACP smoke tests against the intended compatible local T3 installation. Confirm the interactive cancel path, and check the Node.js, Bun and Deno fixture tests. Use disposable fixture data for any import or destructive smoke tests.
3. Run `bun run build` and verify `./dist/t3-sync --help` and `./dist/t3-sync status --json`. Build only the platform/runtime combination you have validated.
4. Review all files that would be published. Exclude real session data, paths specific to the author's machine, credentials, caches and test logs. Keep version and changelog in sync.
5. Open a pull request from `dev` to `main` for the approved milestone. Confirm that CI passes on the resulting `main` commit.
6. Only after release publication is separately approved, tag that exact commit (for example, `v0.1.1`), create the GitHub Release, and attach verified executables with checksums. Source installation remains available.

Example for a local Apple Silicon artifact:

```sh
bun run build
tar -czf dist/t3-sync-darwin-arm64.tar.gz -C dist t3-sync
cd dist
shasum -a 256 t3-sync-darwin-arm64.tar.gz > SHA256SUMS
```

Do not claim support for a platform without testing it. This checklist does not publish anything by itself.

## npm registry

The package exposes a Node-compatible JavaScript executable and has an explicit publish file allowlist. `prepack` builds JavaScript; the installed npm package does not need Bun. Inspect the package using `bun run pack:check`, run the cross-runtime tests, and verify a local tarball installation with Node.js, Bun and Deno before publishing. After publication is separately approved and a registry account is configured, a public package can be published with `bun publish --access public`. Users may then run it directly with `npx t3-sync`, `bunx --bun t3-sync`, or `deno run -A npm:t3-sync`. Global installs are supported by npm, Bun and Deno; see the README for commands, all of which expose the plain `t3-sync` command on the validated Unix platforms. Do not publish test data, build archives or local credentials.
