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

A small, independent CLI for keeping your local AI coding sessions in sync with T3 Code.

**Native and ACP agent sessions → T3 Code.** Preview changes, import or refresh eligible conversations, and clean up unused stale imports — without closing T3 Code, directly writing SQLite, or deleting an original provider session.

```text
◆ t3-sync v0.1.0 · Agent sessions → T3 Code
│  Local-only synchronization. Original sessions are never deleted.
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

## Supported providers

t3-sync uses two official T3 import paths: the native transcript importer and Agent Client Protocol (ACP) session adoption. Codex is **not** a prerequisite.

### Native import

| Agent | Import / refresh | Verified orphan cleanup | Validation |
| --- | --- | --- | --- |
| [Codex](https://github.com/openai/codex) | Yes | Verified default instance | Live preview + fixtures |
| [Claude Code](https://github.com/anthropics/claude-code) | Yes | Verified default instance | Live preview + fixtures |
| [Pi](https://github.com/earendil-works/pi-mono) | Yes | Verified default instance | Fixtures |

The [native T3 importer](https://github.com/pingdotgg/t3code/blob/main/packages/contracts/src/agentSessions.ts) supports mixed-provider projects. It decides refresh eligibility and import limits. Custom or ambiguous instance storage is protected from automatic cleanup.

### ACP import

[Agent Client Protocol](https://agentclientprotocol.com/get-started/introduction) is an open standard for clients to communicate with coding agents. t3-sync uses T3's [session-management API](https://github.com/pingdotgg/t3code/blob/main/packages/contracts/src/acpRegistry.ts) to discover and adopt sessions when the agent advertises the necessary capabilities.

| Agent | Discovery / import path | Validation |
| --- | --- | --- |
| GitHub Copilot | ACP list + load/resume | Live preview + fixtures |
| Google Antigravity | Compatible ACP instance | Fixtures |
| OpenCode | Compatible ACP instance | Fixtures |
| Cursor | Compatible ACP instance | Fixtures |
| Gemini CLI | ACP list, or local metadata + load-only Registry agent | Fixtures |
| Kilo | ACP list + load/resume | Live preview + fixtures |
| Other ACP agents | Automatically detected if list + load/resume are available | Generic fixtures |

**Capability-dependent support:** dedicated built-in T3 integrations may not expose ACP session management. In that case, configure the corresponding ACP Registry or local ACP instance when available, using the same account and native session store. See the [ACP capability matrix](https://github.com/agentclientprotocol/registry/blob/main/.protocol-matrix/latest.md).

**Live preview** means a read-only scan against a running T3 backend. Import, repair, idempotency and cleanup are tested using isolated synthetic data. No real session is modified as part of automated verification.

ACP preserves already-linked conversations and repairs pending imports; completed ACP histories are not automatically refreshed or pruned. See [compatibility](docs/compatibility.md) for storage details, validated versions and all safety limitations.

### Using ACP providers

1. In T3, enable and authenticate your agent. If needed, use **Settings → Providers → Add provider → Show more** to add a compatible ACP agent. Follow the [T3 ACP setup guide](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-acp.md).
2. Add the project to T3 if it is not there already. ACP discovery requires an existing T3 project and matches the session's primary working directory.
3. Run `t3-sync status`, or choose **Preview all changes** in the menu, then review the proposed imports before applying.

t3-sync never installs agents, enables providers, changes sign-in state, or deletes native sessions. For a quicker native-only scan use `--skip-acp`; to scan specific projects use `--project PATH`.

## Install

Requirements: [T3 Code](https://github.com/pingdotgg/t3code), its `t3` CLI on your PATH, and local session data from a supported agent. T3 Code needs a running local backend to synchronize sessions.

### npm and standalone releases

Choose **one** JavaScript runtime:

| Runtime | Run without installing globally | Global install | Run after global install |
| --- | --- | --- | --- |
| Node.js 22.13+ | `npx t3-sync` | `npm install -g t3-sync` | `t3-sync` |
| Bun 1.4.4+ | `bunx --bun t3-sync` | `bun add -g t3-sync` | `t3-sync` |
| Deno 2.9+ | `deno run -A npm:t3-sync` | `deno install -g -A -n t3-sync npm:t3-sync` | `t3-sync` |
| No runtime | [Standalone executable](https://github.com/germondai/t3-sync/releases) | — | Run the downloaded executable |

Bun is only a development/build dependency when using Node.js or Deno. The portable executable works after a global npm or Bun installation on macOS/Linux, even if only Bun is installed. It prefers supported Node.js and falls back to Bun. Use `bunx --bun` or `bun run --bun t3-sync` to explicitly select Bun. Deno installs its own permission-aware launcher. Deno's `-A` grants all permissions; the CLI uses local files, environment variables, subprocesses and loopback networking. macOS (Apple Silicon) is live-tested; macOS and Linux have CI fixture coverage. Windows has not been validated. See [compatibility](docs/compatibility.md) for exact versions.

### From source

Requirements: [Bun](https://bun.sh) for building the project, local session data from at least one supported provider, and [T3 Code](https://github.com/pingdotgg/t3code) with its `t3` CLI on your PATH. T3 Code needs a running local backend to synchronize sessions.

```sh
git clone --branch main https://github.com/germondai/t3-sync.git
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

This builds JavaScript and installs `t3-sync` and the compatibility command `t3-codex-sync` under `~/.local/bin`. The portable Unix launcher uses supported Node.js when available and falls back to Bun. Add the directory to your PATH if necessary. The installer refuses to replace existing commands unless you explicitly use `sh scripts/install-local.sh --replace`, which backs them up.

## Usage

```sh
t3-sync                                    # Interactive menu
t3-sync status                             # Read-only preview
t3-sync status --details                   # Show skipped and unchanged sessions
t3-sync status --skip-acp                  # Fast native-only preview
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

- Uses provider-specific read-only indexes and bounded metadata inspection to estimate missing and changed imports. T3's project scan is authoritative for import scope.
- Calls T3's own importer over its authenticated loopback backend. Reuses the original native session identity; no duplicate conversation is created intentionally.
- Detects stale imported threads using provider instance identity and provider-specific evidence: Codex index/history and rollout files, Claude project transcripts/history, and Pi session files. Preserves active or used T3 threads and unknown sources. Revalidates identity, storage configuration and exact candidate IDs before deletion.
- Reports actual observed thread, message-history, and source-metadata changes after synchronization instead of relying on the importer's count alone. Concurrent changes inside the selected projects may appear in this report.
- Uses temporary scoped T3 authentication, revokes it when finished, and never uploads transcripts or stores credentials. Reads databases with SQLite query-only mode; all thread mutations are server-side T3 operations.

## Limits

This is a safe reconciliation tool, **not** a complete history migrator or backup utility. The T3 built-in importer in the tested version retains at most 200 messages and normally restricts import to recent sessions (30 days) and transcripts up to 4 GiB. T3 may refuse to refresh conversations that have their own T3 runs. Moved projects or sessions without recognized project roots may be skipped. Sessions whose cwd is `~/` appear separately as `No project / home`; T3 currently excludes them from its native importer. Its `No project` group uses managed scratch directories, not the original home cwd. The preview is an estimate; T3 validates eligibility when importing.

T3 imports all supported native sources in a selected project; its project-level importer does not expose a per-provider filter. ACP sessions are imported individually through its adoption endpoint, after rechecking the previewed project and native ID. A bounded, partial ACP scan disables cleanup. Use a narrower project scope or the explicit native-only mode. Local estimates may be incomplete when a provider uses custom storage or an unsupported schema. Cleanup requires an unambiguous default provider instance, verified source identity, complete local evidence and an idle unused T3 thread. Missing or ambiguous storage, custom instances, unverified providers, and T3-created threads are protected. Per-session import, continuous watching and complete history migration are out of scope for v0.1.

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
