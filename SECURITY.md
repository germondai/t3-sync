# Security

The project is currently in development. Until the first official release, security fixes target the `dev` branch; afterward, the latest stable release will be supported. This tool is intended for a trusted user's local T3 Code environment, not for remote or multi-tenant administration.

- Codex history and T3 database files are treated as read-only. Changes go through the local authenticated T3 server.
- Authentication is short-lived and scoped. No telemetry, credential persistence, or remote transcript transfer.
- Pruning is opt-in and must be corroborated by the local index, paginated history and rollout files, and by an idle unused T3 thread. Unknown or inaccessible sources are protected.
- Keep regular backups of your coding sessions. Avoid modifying the same sessions concurrently with a synchronization.

If you discover a security problem, use [GitHub private vulnerability reporting](https://github.com/germondai/t3-sync/security/advisories/new). Do not open public issues for undisclosed vulnerabilities or include secrets, transcript bodies, or personal paths. Please use synthetic fixtures or redacted evidence.
