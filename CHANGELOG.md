# Changelog

All notable changes to this project are documented here.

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
