# Compatibility

## Runtime and platform compatibility

| Component | Version |
| --- | --- |
| macOS | Apple Silicon (arm64) |
| Codex CLI | 0.173.0 |
| T3 Code Nightly | 0.1.14-nightly.20261202.5611 |
| Node.js | 22.23.5, 24.22.3, 26.13.1 |
| Bun | 1.4.5 |
| Deno | 2.9.8 |

The npm package uses compiled JavaScript and the shared `node:sqlite`, `node:child_process`, `node:crypto`, fetch and WebSocket APIs. The supported minimums are Node.js 22.23.5, 24.22.3 and 26.13.1 (respective LTS lines), Bun 1.4.5 and Deno 2.9.8. These versions include recent runtime security fixes; use the newest patched release available in your supported line. Bun is required only for development and building the JavaScript package. The published executable uses a standard Node.js shebang. Node.js users run `t3-sync` after global installation; Bun-only users can explicitly select Bun with `bunx --bun t3-sync` or `bun run --bun t3-sync`. Deno provides its own permission-aware launcher. The Windows T3 CLI lookup supports the official `t3.cmd` shim and `t3.exe` on PATH without invoking a shell.

| Target | Verification |
| --- | --- |
| macOS arm64 | Live read-only backend integration, fixtures and npm package |
| macOS / Linux | Automated CI: lint, typecheck, fixture tests on Node.js, Bun and Deno, build and CLI smoke checks |
| Windows 11 ARM64 | Local synthetic CLI and inventory fixtures under Node.js 22.23.5, Bun 1.4.5 and Deno 2.9.8; npm global installation and launcher verified |

Security baseline (2026-12-02): [Node.js October security releases](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases) cover CVE-2026-111497 (Node2Shell); the [November security releases](https://nodejs.org/en/blog/vulnerability/november-2026-security-releases) set the newer Node.js floors. [Bun 1.4.4](https://bun.com/blog/bun-v1.4.4) includes Brotli fixes, and [Bun 1.4.5](https://bun.com/blog/bun-v1.4.5) includes subsequent security updates. [Deno 2.9.8](https://github.com/denoland/deno/releases/tag/v2.9.8) is the latest stable release in its supported line at review time. This is a point-in-time baseline, not a guarantee against future vulnerabilities. The next [Node.js security releases](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases) are scheduled for December 9.

The runtime requirements describe tested fixture versions, not a claim that every runtime combination has been live-tested. Other T3 versions may work, but the tool checks the required tables and columns before reading or changing anything. Runtime integration depends on T3's internal orchestration protocol 2, `agentSessions.scan`, `agentSessions.import`, and `orchestration.dispatchCommand` for deleting an unused orphaned T3 thread. It uses the existing T3 local auth CLI to issue and revoke temporary scopes. `doctor` checks version availability, metadata schemas and runtime configuration; it is not a comprehensive guarantee of future RPC compatibility.

## Windows

Install the standalone T3 CLI and add it to PATH. Run `npx t3-sync` or install globally with `npm install -g t3-sync` using a supported Node.js version. Bun and Deno can also run the JavaScript package explicitly. The fixture suite and the npm global launcher have been tested on Windows 11 ARM64. Live T3 integration and Windows x64 CI are not yet verified.

## Provider storage

The native scanner currently advertises Codex (`codex`), Claude Code (`claudeAgent`) and Pi (`pi`). It can import multiple providers into the same project. The local metadata adapters cover these three providers; other scanner sources remain importable through T3, but cannot be automatically pruned. ACP agents also have a separate capability-based import path described below.

| Provider | Default location | Environment override |
| --- | --- | --- |
| Codex | `~/.codex` | `CODEX_HOME` |
| Claude Code | `~/.claude/projects` | `CLAUDE_CONFIG_DIR` (config root) |
| Pi | `~/.pi/agent/sessions` | `PI_CODING_AGENT_SESSION_DIR`, or `PI_CODING_AGENT_DIR` (agent root) |

`T3CODE_HOME` overrides `~/.t3`. The local adapters also inspect T3's configured enabled provider instances and their supported storage settings. Same-provider roots pointing at the same directory are deduplicated. Shadow or ambiguous layouts are delegated to T3 rather than guessed.

Codex is optional; a missing provider store does not prevent importing another provider. The `doctor` command distinguishes required T3 checks from optional provider inventories. Cleanup is limited to verified, unambiguous default instances. Codex requires both SQLite indexes and rollout evidence; Claude requires complete transcript discovery and readable history/index evidence; Pi requires complete session-directory discovery with validated session headers and evidence of a populated store. Missing, unreadable, truncated or changed storage protects the import. Custom instances and unknown providers are not automatically pruned.

Codex and Claude Code have been exercised against a running local T3 backend in read-only mode. Pi import/reconciliation and cleanup of all providers are covered by synthetic fixtures; a real Pi installation has not been exercised. An opt-in isolated T3 backend test on macOS verifies actual Codex import, refresh, idempotency and orphan cleanup, using only synthetic session files.

The service endpoint must be loopback. If T3 is closed, non-interactive commands return an actionable error. Live T3 integration has not been verified on Linux or Windows.

## Known limitations

- T3 deliberately excludes the home root and its managed scratch project from native imports. The `No project / home` classification identifies affected provider sessions without changing their working directory. Safe support depends on an upstream external-session adoption mechanism that separates display grouping from runtime cwd. The upstream [native scanner](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/project/AgentSessionScanner.ts) excludes this root from both discovery and import. The isolated real-server test verifies the home session is reported as unassigned and left unchanged.

- T3 controls native importer eligibility and history retention. The current import limits are documented and intentionally respected.
- File modifications, compaction and segmented rollout rotation can alter metadata without changing displayed messages. Result reporting distinguishes both.
- A moved Codex session may retain an outdated `session_meta.cwd`; the preview marks it as relocated. No transcript is rewritten to force an import.
- The tool cannot reliably refresh a T3-used thread if the importer rejects it. Such threads are protected from pruning even if their native origin disappears.
- The tool can verify observed changes but cannot guarantee the importer returns a per-session plan. Full history import is not promised. Native transcript imports are project-scoped; ACP imports use individually previewed session IDs.

## ACP session adoption

T3 exposes `server.getConfig`, `server.listAcpRegistrySessions` and `server.importAcpRegistrySession`. t3-sync uses the provider snapshot's advertised native session capabilities. The [ACP contract](https://github.com/pingdotgg/t3code/blob/main/packages/contracts/src/acpRegistry.ts) distinguishes list, load and resume. Existing T3 projects are required for listing; imported sessions are matched to their exact primary cwd. The native provider instance and session ID identify the thread. Completed linked histories and T3-created threads are never refreshed or pruned by t3-sync merely because a session is absent from an ACP list.

For GitHub Copilot, Antigravity, OpenCode, Cursor and other list-capable ACP agents, configure a ready ACP Registry or local ACP instance in T3 and use the same underlying session store. Dedicated T3 drivers that do not advertise this API are explicitly reported as unsupported or disabled. Gemini's current Registry agent advertises loadSession but may lack session/list, so its load-only fallback verifies the native Gemini project registry/ownership marker and project hash, then reads bounded JSON/JSONL session metadata from the configured Gemini home. It adopts through T3's normal ACP import endpoint; it never rewrites a transcript. Unknown or ambiguous local formats are skipped. Gemini's source file and provider binding are rechecked before apply.

The default ACP scan runs at most two provider workers, with bounded project pairs, pagination and time. Partial scans are reported; use one or more `--project` arguments to narrow the scope. `--skip-acp` disables ACP listing without changing provider settings. ACP cleanup is intentionally unavailable. These capabilities depend on the agent/version and the running T3 build, not simply the provider name.

## Provider validation matrix

| Agent | Live read-only scan | Synthetic import and reconciliation |
| --- | --- | --- |
| Codex | Yes | Yes, including verified cleanup |
| Claude Code | Yes | Yes, including verified cleanup |
| Pi | Not yet | Yes, including verified cleanup |
| GitHub Copilot | Yes | Yes |
| Kilo | Yes | Generic ACP path |
| Antigravity | Not yet | Generic ACP path |
| OpenCode | Not yet | Generic ACP path |
| Cursor | Not yet | Generic ACP path |
| Gemini CLI | Not yet | Yes, including load-only fallback |

ACP fixture tests cover paginated discovery, exact project matching, import/repair, idempotency, concurrent adoption, linked-history protection, and partial scans. All real-server import and cleanup tests use isolated synthetic data, never a user's actual sessions.

When a schema or protocol changes, report the provider, T3 and runtime versions with a synthetic reproduction. Do not bypass the compatibility guard or upload your local databases.
