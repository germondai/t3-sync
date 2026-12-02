# Security

The project is currently in development. Until the first official release, security fixes target the `dev` branch; afterward, the latest stable release will be supported. This tool is intended for a trusted user's local T3 Code environment, not for remote or multi-tenant administration.

- Original provider history and T3 database files are treated as read-only. Changes go through the local authenticated T3 server.
- Authentication is short-lived and scoped. t3-sync itself has no telemetry or credential persistence and communicates with the loopback T3 backend only. T3 and configured agents may make their normal provider network requests.
- Pruning is opt-in and must be corroborated by verified provider-specific local evidence and by an idle unused T3 thread. Unknown, custom, ambiguous or inaccessible sources are protected. ACP session adoption is limited to previewed native IDs and rechecked project roots; linked ACP threads are never automatically pruned. The native ACP deletion endpoint is never called.
- Keep regular backups of your coding sessions. Avoid modifying the same sessions concurrently with a synchronization.

If you discover a security problem, use [GitHub private vulnerability reporting](https://github.com/germondai/t3-sync/security/advisories/new). Do not open public issues for undisclosed vulnerabilities or include secrets, transcript bodies, or personal paths. Please use synthetic fixtures or redacted evidence.
