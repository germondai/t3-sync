# Changelog

## 0.1.2 (2026-12-04)

- Add an isolated real T3 backend integration test for native Codex import, refresh, idempotency, orphan cleanup and home-session protection.
- Resolve Windows T3 launchers without invoking a command shell, and add Windows fixture checks to CI.
- Distribute one architecture-independent npm package with a standard Node.js launcher. Native standalone binaries are no longer distributed.

## 0.1.1 (2026-12-02)

- Require patched runtime versions and skip unsupported Node.js installations in the portable launcher.
- Improve CLI messages and documentation without changing synchronization behavior.
- Handle invalid T3 runtime metadata consistently and close database handles on initialization or doctor errors.
- Verify the supported runtime versions with synthetic fixtures.
- Add a dry-run demo using synthetic data.

## 0.1.0 (2026-12-02)

- Synchronization of local Codex, Claude Code and Pi sessions to T3 Code through the running T3 backend.
- Interactive English menu, project selection, dry runs and explicit confirmation.
- Global and project-scoped import/refresh, verified cleanup of unused orphaned imports, and compatibility checks.
- Distinct observed changes for new imports, message history, metadata refreshes and removals.
- Read-only metadata access, scoped temporary local authentication and synthetic safety tests.
- One compiled JavaScript package for Node.js, Bun and Deno, with a portable Unix global launcher and optional standalone executable.
- Multi-provider projects, custom instance imports, provider-aware previews and conservative default-instance cleanup.
- Capability-driven ACP session discovery, import and pending-history repair (Copilot, Antigravity, OpenCode, Cursor, Gemini CLI and other compatible ACP agents); bounded Gemini load-only fallback and safe partial scans.
