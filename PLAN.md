# t3-sync project plan

**Status:** v0.1.0 MVP implemented and validated locally; published on GitHub and npm. The sections below describe the original design and follow-up roadmap.

An independent, local-first CLI for reconciling external provider sessions with T3 Code's imported conversations while T3 is running. The provider remains the source of truth. The tool does not delete or modify original provider sessions and does not directly write to T3's SQLite databases.

## Why a separate tool?

- T3 Code already offers project imports, but its built-in importer has limits (recent sessions, transcript size, retained message count) and does not provide a complete reconciliation workflow.
- [t3-import](https://github.com/CarlosGtrz/t3-import) offers richer import/sync/replacement, but writes to T3's database and requires T3 to be closed.
- [t3code-import](https://github.com/paulomanrique/t3code-import) also offers full-text imports with direct database writes and an offline workflow.
- [T3 upstream Ideas #6680](https://github.com/pingdotgg/t3code/discussions/6680), including [#7748](https://github.com/pingdotgg/t3code/issues/7748), already tracks external session discovery/reconciliation. This project is an independent safe, manual, online workflow in the meantime, not a claim to invent synchronization.

## 0.1.0 scope

- Interactive English terminal menu: preview, import/refresh all, import/refresh selected projects, prune orphaned imports, full sync, quit.
- Non-interactive commands: `t3-sync status`, `t3-sync sync --dry-run`, `t3-sync sync --apply`, flags `--project`, `--import-only`, `--prune-only`, `--json`, `--no-color`. Writes must be explicitly requested. Preserve existing local commands during migration.
- Project picker with counts, clear progress, and a final report of actually added threads, updated histories, updated source metadata, removed imports, skipped records and errors. Collapsible/optional details for unchanged and unsupported sessions.
- Show source inventory, project mapping, imported state, and reasons for skipped sessions (large/old transcript, relocated directory, unsupported provider, active or previously used T3 thread). Estimates must be distinguished from actual server results.
- Detect a stopped T3 backend and offer to start it on an interactive terminal (never silently start or stop services). Clear errors on unsupported versions or missing dependencies.

## Implementation

Use Bun + TypeScript for development, shared `node:sqlite` in read-only mode, standard WebSocket, built-in test runner, and a small prompt library such as `@clack/prompts`. No daemon, Electron app, web server, or custom database. Prefer standard platform libraries and one presentation dependency.

```
t3-sync/
  src/
    cli.ts             # arguments, exit codes, menu and confirmation
    providers.ts       # provider-specific local catalog adapters
    acp.ts             # capability-based ACP discovery and pagination
    gemini.ts          # load-only Gemini metadata fallback
    inventory.ts       # read-only T3 reconciliation and compatibility checks
    reconcile.ts       # pure plan, stale/unknown decisions, result diff
    t3-client.ts       # scoped local auth and existing T3 RPC calls
    output.ts          # terminal summaries and JSON reporting
  tests/               # synthetic fixtures; never use a real user's sessions
  docs/
    compatibility.md
  package.json
  bun.lock
  README.md
  LICENSE
  SECURITY.md
  .github/workflows/
  PLAN.md
```

Local working prototype: `~/.local/bin/t3-codex-sync` and `~/.local/bin/t3-sync`. Port their behavior, not personal data or logs. Reuse T3's importer and server-side thread operations; do not generate or insert orchestration events manually. Prefer the Codex app-server metadata API when available; isolate read-only schema-dependent fallbacks behind compatibility checks. Treat T3 internal RPC and SQLite schemas as version-sensitive, not stable public APIs.

## Safety contracts

1. Dry run by default; explicit confirmation for apply. Plan-based cleanup must revalidate the exact candidate IDs immediately before each deletion. Never turn an incomplete/failed scan, moved path, missing home directory, stale index, compressed transcript, or temporarily unavailable provider into evidence of deletion.
2. Match by provider instance + native session ID, never title. Do not touch active runs, T3-owned threads, or imported threads with T3-only work. Mark questionable records protected/disconnected; no force override in MVP.
3. Never modify original provider history, delete provider-native sessions, directly write SQLite, clear IndexedDB, or restart T3 just to synchronize. Apply only supported T3 server operations and verify resulting state.
4. Local loopback only. Use temporary scoped credentials, revoke them in a `finally` block, no secret output or telemetry; t3-sync does not upload transcripts itself. T3 and its configured agents retain their normal network behavior. Read only metadata or bounded local records; don't load entire multi-GiB transcripts to estimate changes.
5. Idempotent reruns, no duplicate imports; separate new imports from history refreshes and source metadata refreshes. Never equate a scan's project count with eligible session count, or successful RPC with a real update.

## Quality and release gates

- Unit fixtures for project movement, compressed/segmented rollouts, missing vs inaccessible originals, protected/active threads, duplicate IDs, old/large transcripts, accurate counts, explicit confirmation and JSON output.
- Integration test using isolated fixture databases and mocked local RPC; no mutations of real provider/T3 data in CI. A separate opt-in smoke test against a running compatible T3, including preview, idempotent import and safe pruning of disposable test data.
- `bun test`, typecheck, lint/format, dependency and artifact review. English README with install, examples, tested versions, limits, architecture and troubleshooting. MIT license; independent/unofficial disclaimer, no T3 logos/branding or implication of endorsement. Never commit private paths, UUIDs, session data, credentials or raw logs.
- First release: one compiled JS package for Node.js, Bun and Deno on macOS arm64 (verified), plus a standalone binary. Linux support when exercised. Publish GitHub Releases with compiled binaries/checksums after verified native builds; do not claim Windows support before testing, do not add background installers or automatic updates in v0.1.

## Follow-up, not 0.1.0

Unassigned external sessions (including `~/`): adopt them into the T3 `No project` UI grouping while retaining the original native cwd, without relocating files to managed scratch directories. Full history import using provider paginated APIs, per-session transcript import outside ACP, incremental refresh of T3-used conversations, additional upstream-supported agent import sources, Linux/Windows compatibility, optional native upstream integration. These require supported T3 mechanisms; do not bypass import limits or rewrite T3's internal event store merely to claim full sync.

### Protected import recovery

A local recovery on December 3, 2026 confirmed a distinct use case: the same provider session had newer history in its native client, but its T3 copy contained obsolete history and failed attempts to resume while the native client held the writer lock. Once the native session was closed and the lock had actually been released, the original provider session was healthy. T3's ordinary import still refused to replace the history because the imported thread had its own runs, even though every run had failed.

A narrowly authorized recovery using T3's existing server APIs restored the same deterministic imported thread ID. The original transcripts were backed up and verified byte-for-byte (SHA-256) unchanged after recovery. The T3 copy received the latest imported message window, returned to idle with no failed runs, and retained its native resume identity. Import operated at project scope and added one separately approved missing session. This was a manual, version-specific recovery, not a feature shipped in v0.1.0 or proof that every used thread is safe to replace.

Proposed follow-up: an explicit recovery operation for a single protected imported thread, separate from normal sync and never part of automatic prune.

- Start with a read-only plan that identifies the provider, provider instance, native session ID, T3 thread ID, lock/activity status, T3-only history, and every additional project import/refresh that the server might perform.
- Prefer an upstream supported per-session refresh that preserves T3-only messages. Until such an API exists, keep normal protection of used histories. A replacement recovery should qualify only a narrowly selected failed-run copy with no active/pending work, session binding, T3-only successful runs or other valuable local state. Fail closed when those facts cannot be established, when any other project thread would be modified unexpectedly, or when available recovery APIs are unsupported.
- Never stop another user's client, remove a writer lock, mutate an original provider transcript, write the T3 database, or use a restore operation as ordinary sync. Wait for the owner to release the exact session and recheck it before any write. Prepare a scoped private backup of the T3 copy and relevant provider transcripts and verify sufficient storage. Explain explicitly that replacement could discard the T3-only failed attempts and is limited to the provider importer's retained message window.
- If project-wide import is the only supported API, disclose additional eligible imports up front and require explicit approval of their exact scope. Revalidate immediately before recovery. Prefer a supported operation that does not leave the copy absent on a failed import; never promise atomicity if the server does not provide it.
- After recovery verify the restored identity, live status, transcript metadata, message window, provider resume identity, and original file integrity. Report actual changes, partial failure and backup location. If import fails, keep the backup and provide a safe recovery path; do not blindly retry deletion.

Acceptance: synthetic fixtures for changed source history, failed-only versus successful T3 runs, held locks, changed project scope, incomplete reads, failed import and post-import identity mismatch. Discuss the missing per-thread/incremental import contract upstream before exposing this workflow as a general feature.

## Delivery sequence

1. Migrate the proven scripts into the standalone repository, preserve working local commands, isolate safety decisions, inventory, T3 API and UI.
2. Polish CLI and implement focused tests/fixtures, compatibility guard, documentation, license and CI. Verify locally in one grouped test phase.
3. Review diff and private-data boundary, prepare `v0.1.0` candidate and test installation/compiled binary. Publish source to the development branch. Official GitHub releases and npm publication require separate approval.
4. Optionally share the working tool as a comment on upstream #6680 rather than open a duplicate feature discussion. Follow [T3 contribution guidelines](https://github.com/pingdotgg/t3code/blob/main/CONTRIBUTING.md).
