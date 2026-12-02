# Compatibility

## Validated local configuration

| Component | Version |
| --- | --- |
| macOS | Apple Silicon (arm64) |
| Codex CLI | 0.173.0 |
| T3 Code Nightly | 0.1.14-nightly.20261202.5611 |
| Node.js | 26.7.0 |
| Bun | 1.4.6 canary (33da2f337) |
| Deno | 2.9.5 |

The npm package uses compiled JavaScript and the shared `node:sqlite`, `node:child_process`, `node:crypto`, fetch and WebSocket APIs. Runtime targets are Node.js 22.13+, Bun 1.4.4+ and Deno 2.9+; the versions above are the locally tested versions. Bun is required only to build from source or compile standalone binaries.

Other versions may work, but the tool checks the required tables and columns before reading or changing anything. Runtime integration depends on T3's internal orchestration protocol 2, `agentSessions.scan`, `agentSessions.import`, and `orchestration.dispatchCommand` for deleting an unused orphaned T3 thread. It uses the existing T3 local auth CLI to issue and revoke temporary scopes. `doctor` checks version availability, metadata schemas and runtime configuration; it is not a comprehensive guarantee of future RPC compatibility.

`CODEX_HOME` and `T3CODE_HOME` override the default `~/.codex` and `~/.t3` directories. Use the matching data directories of the default local Codex provider; imports from other provider instances are not considered safe to prune. The service endpoint must be loopback. If T3 is closed, non-interactive commands return an actionable error. Linux/Windows runtime integration has not been verified as part of this release.

## Known limitations

- T3 deliberately excludes the home root and its managed scratch project from native imports. The `No project / home` classification identifies affected Codex sessions without changing their working directory. Safe support depends on an upstream external-session adoption mechanism that separates display grouping from runtime cwd.

- T3 controls native importer eligibility and history retention. The current import limits are documented and intentionally respected.
- File modifications, compaction and segmented rollout rotation can alter metadata without changing displayed messages. Result reporting distinguishes both.
- A moved Codex session may retain an outdated `session_meta.cwd`; the preview marks it as relocated. No transcript is rewritten to force an import.
- The tool cannot reliably refresh a T3-used thread if the importer rejects it. Such threads are protected from pruning even if their native origin disappears.
- The tool can verify observed changes but cannot guarantee the importer returns a per-session plan. For the v0.1 release, full history import and individual-ID import are not promised.

When a schema or protocol changes, report the Codex and T3 versions with a synthetic reproduction. Do not bypass the compatibility guard or upload your local databases.
