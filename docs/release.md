# Release procedure

1. Run `bun install --frozen-lockfile`, `bun run check`, `bun run typecheck` and `bun test`.
2. Run a read-only smoke test against the intended compatible local T3 installation and confirm the interactive cancel path. Use disposable fixture data for destructive smoke tests.
3. Run `bun run build` and verify `./dist/t3-sync --help` and `./dist/t3-sync status --json`. Build only the platform/runtime combination you have validated.
4. Review all files that would be published. Exclude real session data, paths specific to the author's machine, credentials, caches and test logs. Keep version and changelog in sync.
5. After publication is approved, create a public GitHub repository, tag a release, and attach the verified executable and checksum. Source installation remains available.

Example for a local Apple Silicon artifact:

```sh
bun run build
tar -czf dist/t3-sync-darwin-arm64.tar.gz -C dist t3-sync
cd dist
shasum -a 256 t3-sync-darwin-arm64.tar.gz > SHA256SUMS
```

Do not claim support for a platform without testing it. This checklist does not publish anything by itself.

## npm registry

The package exposes a Bun-backed `t3-sync` executable and has an explicit publish file allowlist. Inspect the package using `bun pm pack --dry-run` and install a local tarball into an isolated global Bun directory before publishing. After publication is separately approved and a registry account is configured, a public package can be published with `bun publish --access public`. Users may then install it with `bun add -g t3-sync`. Do not publish test data, build archives or local credentials.
