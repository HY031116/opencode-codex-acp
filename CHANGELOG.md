# Changelog

All notable changes to this project are documented here.

## 1.2.0 (2026-12-04)

### Added

- TUI status panel: `/codex-status` (aliases `/codex-tasks`, `/codex-panel`) and a palette command showing task state, progress, background work, subagents, and results.
- Shared RPC contract (`./rpc`) exposing task summaries from the server to the TUI.
- `./tui` and `./rpc` package exports.

## 1.1.0 (2026-12-04)

### Changed

- Upgraded from ACP v1 to **ACP v2** with automatic v1 fallback.
- Completion is now detected from `state_update: idle` + `stopReason` instead of the `session/prompt` response; prompts carry an `idempotencyKey`.
- `session/cancel` now follows the v2 notification form; `session/close` is used when recycling sessions.
- Mode changes use `session/set_config_option` on v2.

### Added

- Native `subagent_update` child sessions are tracked and shown in `codex_status`.
- `state_update.background` work is reported in task status.
- `codex_status`, `codex_send`, and `codex_cancel` tools for background task observability and control.
- Task results are injected back into the originating OpenCode session as synthetic messages on completion.
- Session reuse for follow-ups, with idle/live-session recycling.
- Updated Chinese and English documentation for v2 collaboration.

## 1.0.0 (2026-12-04)

### Added

- Initial public release.
- `codex_delegate` tool: delegate a task to Codex over ACP and return its final answer.
- `codex` subagent that forwards tasks and relays results verbatim.
- Minimal ACP v1 stdio client (`acp-client.js`) with `initialize`, `session/new`, `session/prompt`, `session/cancel`, permission requests, and client-side filesystem handlers.
- Filesystem confinement to the session working directory.
- Codex tool-call progress surfaced through OpenCode tool progress.
- Configurable adapter command, args, approval mode, timeout, and debug logging.
- Chinese and English documentation, example configuration, and MIT license.
