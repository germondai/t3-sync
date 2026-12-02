# Security

The current supported version is the latest 0.1.x release. This tool is intended for a trusted user's local T3 Code environment, not for remote or multi-tenant administration.

- Codex history and T3 database files are treated as read-only. Changes go through the local authenticated T3 server.
- Authentication is short-lived and scoped. No telemetry, credential persistence, or remote transcript transfer.
- Pruning is opt-in and must be corroborated by the local index, paginated history and rollout files, and by an idle unused T3 thread. Unknown or inaccessible sources are protected.
- Keep regular backups of your coding sessions. Avoid modifying the same sessions concurrently with a synchronization.

If you discover a security problem, use GitHub private vulnerability reporting if available. Otherwise open an issue describing the problem without including secrets, transcript bodies, or personal paths. Please use synthetic fixtures or redacted evidence.
