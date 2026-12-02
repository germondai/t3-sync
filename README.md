<h1 align="center">
  <a href="https://github.com/germondai/t3-sync" target="_blank">
    <img align="center" src="https://icons.germondai.com/icons?i=typescript,nodejs,bun,deno" alt="TypeScript, Node.js, Bun and Deno" /><br/><br/>
    <span>t3-sync</span>
  </a>
</h1>

<p align="center">
  <a href="https://github.com/germondai/t3-sync/actions/workflows/ci.yml"><img src="https://github.com/germondai/t3-sync/actions/workflows/ci.yml/badge.svg?branch=dev" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
</p>

## **Welcome** to <a href="https://github.com/germondai/t3-sync" target="_blank">**t3-sync**</a>! 👋

A small, independent CLI for keeping your local Codex sessions in sync with T3 Code.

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

> **Development preview:** the source is available on `dev`. The first official release and npm publication are still pending.

### From source (available now)

Requirements: [Bun](https://bun.sh) for building the project, local [Codex CLI](https://github.com/openai/codex), and [T3 Code](https://github.com/pingdotgg/t3code) with its `t3` CLI on your PATH. T3 Code needs a running local backend to synchronize sessions.

```sh
git clone https://github.com/germondai/t3-sync.git
cd t3-sync
bun install --production --frozen-lockfile
bun run build:js
```

Run the same JavaScript package using your preferred runtime:

```sh
node lib/cli.js
bun lib/cli.js
deno run -A lib/cli.js
```

Or create a global command with the local installer:

```sh
bun run install:local
```

This builds JavaScript and installs `t3-sync` and the compatibility command `t3-codex-sync` under `~/.local/bin`. The default launcher uses Node.js. Add the directory to your PATH if necessary. The installer refuses to replace existing commands unless you explicitly use `sh scripts/install-local.sh --replace`, which backs them up.

### npm and standalone releases (planned)

After the first registry publication, you will be able to choose **one** JavaScript runtime:

| Runtime | Install / run |
| --- | --- |
| Node.js 22.13+ | `npm install -g t3-sync`, then `t3-sync` |
| Bun 1.4.4+ | `bunx --bun t3-sync` |
| Deno 2.9+ | `deno install -g -A -n t3-sync npm:t3-sync`, then `t3-sync` |
| No runtime | Standalone executable from [GitHub Releases](https://github.com/germondai/t3-sync/releases) |

Bun is not required when running the compiled JavaScript with Node.js or Deno. The npm executable uses a standard Node shebang; `bun add -g t3-sync` also installs it, but Bun-only users should run `bunx --bun t3-sync` or invoke the installed script with Bun explicitly. Deno needs local file, environment, subprocess and loopback-network access; `-A` grants all permissions. See [compatibility](docs/compatibility.md) for validated versions and platforms.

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

New work targets the `dev` branch. The `main` branch is reserved for stable milestones and official releases. See [contributing](CONTRIBUTING.md) for the workflow and [release procedure](docs/release.md) for maintainers.

```sh
bun install --frozen-lockfile
bun run check
bun run typecheck
bun test
bun run build:js
T3_SYNC_TEST_ENTRY=lib/cli.js node --test tests/cli.test.ts tests/inventory.test.ts
T3_SYNC_TEST_ENTRY=lib/cli.js deno test -A --no-check tests/cli.test.ts tests/inventory.test.ts
bun run build
./dist/t3-sync --help
```

GitHub Actions runs linting, typechecking, synthetic tests, cross-runtime CLI and database tests, package inspection and a CLI build on pull requests and pushes. It does not access local conversations or publish releases.

The test suite uses temporary synthetic SQLite databases and mocked T3 operations, never real user chats. `bun run build` produces a platform-native executable. See [release notes](docs/release.md) for packaging.

Related work: [upstream T3 discussion #6680](https://github.com/pingdotgg/t3code/discussions/6680), [t3-import](https://github.com/CarlosGtrz/t3-import), and [t3code-import](https://github.com/paulomanrique/t3code-import). Those standalone importers offer richer offline history migration; this project intentionally focuses on a small, live, server-mediated workflow.

## Contributing

Bug reports, feature ideas and pull requests are welcome. Use [synthetic or redacted examples](CONTRIBUTING.md) rather than sharing real session data. For vulnerabilities, follow the [security policy](SECURITY.md).

## License

[MIT](LICENSE). This project is free and open source.

---

<p align="center">
    <span>Made with ❤️ by</span>
    <a href="https://github.com/germondai" target="_blank">@germondai</a>
</p>
