# t3-sync

A small, independent CLI for reconciling local Codex sessions with T3 Code.

**Codex → T3 Code.** Preview changes, import or refresh eligible conversations, and clean up unused stale imports — without closing T3 Code, directly writing SQLite, or deleting a Codex session.

```text
◆ t3-sync v0.1.0 · Codex → T3 Code
│  Local-only synchronization. Codex sessions are never deleted.
◇ Choose an action
│  ● Preview all changes
│  ○ Import & refresh all projects
│  ○ Select projects to refresh
│  ○ Clean up stale imports
│  ○ Full sync
│  ○ Check compatibility
│  ○ Exit
```

Unofficial community tool. Not affiliated with or endorsed by T3 Code or OpenAI.

## Install

Once the package is published to the public npm registry, installation will be available via:

```sh
bun add -g t3-sync
```

Until then, install from source below.

Requirements: [Bun](https://bun.sh), local [Codex CLI](https://github.com/openai/codex), and T3 Code with its `t3` CLI on your PATH. T3 Code must have a running local backend for synchronization. On macOS, the interactive menu can offer to start the app.

Clone this repository, then:

```sh
bun install --production --frozen-lockfile
bun run install:local
```

The installer creates `t3-sync` and a compatibility command `t3-codex-sync` under `~/.local/bin`. It refuses to replace existing commands unless explicitly requested. To migrate earlier local scripts, run `sh scripts/install-local.sh --replace`; the old files are backed up.

If that directory is not already on your PATH, add `~/.local/bin` to your shell's PATH. You can also run `bun src/cli.ts` directly from the checkout.

## Usage

```sh
t3-sync                                    # Interactive menu
t3-sync status                             # Read-only preview
t3-sync status --details                   # Show skipped and unchanged sessions
t3-sync sync --apply --import-only         # All projects, no deletions
t3-sync sync --project . --import-only     # Preview one exact project root
t3-sync sync --apply --project .           # Apply just that project's plan
t3-sync sync --prune-only                  # Preview unused stale imports
t3-sync sync --apply --prune-only          # Remove verified stale T3 imports
t3-sync sync --apply                       # Full sync
t3-sync doctor                             # Check compatibility
t3-sync status --json                      # Structured, local output
```

Without `--apply`, CLI operations never modify threads. The interactive menu always previews the selected scope and asks for confirmation. `--project` accepts an exact T3 project directory and can be repeated. `--no-color` disables styled output; `--json` emits one local JSON document. The JSON may include your machine's local paths and session titles, so redact it before sharing.

## What it does

- Uses Codex's local read-only metadata and bounded rollout inspection to estimate missing and changed imports.
- Calls T3's own importer over its authenticated loopback backend. Reuses the original native session identity; no duplicate conversation is created intentionally.
- Detects stale imported Codex threads using provider identity, the Codex index, paginated history, and rollout files. Preserves active or used T3 threads and unknown sources. Rechecks exact candidate IDs before deletion.
- Reports actual observed thread, message-history, and source-metadata changes after synchronization instead of relying on the importer's count alone. Concurrent changes inside the selected projects may appear in this report.
- Uses temporary scoped T3 authentication, revokes it when finished, and never uploads transcripts or stores credentials. Reads databases with SQLite query-only mode; all thread mutations are server-side T3 operations.

## Limits

This is a safe reconciliation tool, **not** a complete history migrator or backup utility. The T3 built-in importer in the tested version retains at most 200 messages and normally restricts import to recent sessions (30 days) and transcripts up to 4 GiB. T3 may refuse to refresh conversations that have their own T3 runs. Moved projects or sessions without recognized project roots may be skipped. Codex sessions whose cwd is `~/` appear separately as `No project / home`; T3 currently excludes them from its native importer. Its `No project` group uses managed scratch directories, not the original home cwd. The preview is an estimate; T3 validates eligibility when importing.

Cleanup supports only the default local Codex provider. Mixed-provider projects are excluded because T3's project-level importer does not expose a per-provider filter. T3-created threads and imports from other provider instances are not pruned. Per-session import, continuous watching, complete history migration and additional providers are out of scope for v0.1.

T3's internal RPCs and metadata schema are version-sensitive. See [compatibility](docs/compatibility.md). Unknown schemas fail closed; an incomplete scan cannot trigger pruning. Do not perform concurrent edits/deletions of the same sessions while applying a sync. T3 has no atomic stale-import deletion condition; the tool revalidates immediately before dispatch.

## Development

```sh
bun install --frozen-lockfile
bun run check
bun run typecheck
bun test
bun run build
./dist/t3-sync --help
```

GitHub Actions runs linting, typechecking, synthetic tests, package inspection and a CLI build on pull requests and pushes. It does not access local conversations or publish releases.

The test suite uses temporary synthetic SQLite databases and mocked T3 operations, never real user chats. `bun run build` produces a platform-native executable. See [release notes](docs/release.md) for packaging.

Related work: [upstream T3 discussion #6680](https://github.com/pingdotgg/t3code/discussions/6680), [t3-import](https://github.com/CarlosGtrz/t3-import), and [t3code-import](https://github.com/paulomanrique/t3code-import). Those standalone importers offer richer offline history migration; this project intentionally focuses on a small, live, server-mediated workflow.

MIT licensed. See [LICENSE](LICENSE) and [SECURITY](SECURITY.md).
