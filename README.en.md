# opencode-codex-acp

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![OpenCode](https://img.shields.io/badge/OpenCode-v2-00B3B8)](https://opencode.ai)
[![ACP v2](https://img.shields.io/badge/ACP-v2-blueviolet)](https://agentclientprotocol.com/protocol/v2/overview)

An [OpenCode](https://opencode.ai) plugin that lets the model delegate work to [OpenAI Codex](https://github.com/openai/codex) over the **Agent Client Protocol v2**.

[中文 README](README.md) · [Changelog](CHANGELOG.md)

## Why

OpenCode's built-in `opencode acp` makes **OpenCode an agent** for editors like Zed. This plugin fills the opposite direction: **OpenCode becomes the ACP client**, and Codex is the agent.

It speaks ACP v2 semantics:

- `session/prompt` returns on **message insertion**, not completion. Completion arrives as `state_update` with `state: "idle"` and a `stopReason`.
- `state_update.background` reports detached terminals, tool calls, and child sessions.
- Codex subagents are exposed as native `subagent_update` child sessions.
- Falls back to ACP v1 when the adapter does not support v2 (v1 uses the prompt response as completion).

```text
OpenCode model ──codex_delegate──► Plugin (ACP client, background task) ──stdio JSON-RPC──► codex-acp ──► Codex
                                        │  state_update: running / idle
                                        │  subagent_update / background / permission
                                        ▼
                          completion injected into the OpenCode session
```

## What you get

| Kind | Name | Purpose |
| --- | --- | --- |
| Tool | `codex_delegate` | Submit a task, return a task ID immediately, run Codex in the background |
| Tool | `codex_status` | Query state, elapsed time, background work, Codex subagents, and the result |
| Tool | `codex_send` | Follow up on the same Codex session (context preserved) |
| Tool | `codex_cancel` | Cancel a running task |
| Agent | `codex` | Dispatcher that relays the task and the final answer |

When a task finishes, a `[Codex 后台任务 ...]` message is injected into the originating session so the model can report it without polling.

## Requirements

| Requirement | Notes |
| --- | --- |
| OpenCode v2 | Uses the V2 plugin API; V1 is not compatible |
| Node.js | Needed by `codex-acp`; Node 20+ recommended |
| `codex-acp` | Local adapter, see installation below |
| Codex auth | ChatGPT sign-in, `CODEX_API_KEY`, or `OPENAI_API_KEY` |

Zero third-party dependencies — only Node built-ins.

## Quick start

### 1. Install and authenticate the adapter

```bash
npm install -g @agentclientprotocol/codex-acp
codex-acp --version
```

Sign in with ChatGPT (`codex login`) or an API key:

```bash
export CODEX_API_KEY=sk-...   # PowerShell: $env:CODEX_API_KEY="sk-..."
```

### 2. Install the plugin

Clone into the global plugin directory (OpenCode discovers it automatically):

```bash
git clone https://github.com/HY031116/opencode-codex-acp.git \
  ~/.config/opencode/plugins/codex-acp
```

PowerShell:

```powershell
git clone https://github.com/HY031116/opencode-codex-acp.git `
  "$env:USERPROFILE\.config\opencode\plugins\codex-acp"
```

Alternatives: `opencode plugin add github:HY031116/opencode-codex-acp`, or the explicit config in [`examples/opencode.jsonc`](examples/opencode.jsonc).

### 3. Verify

```bash
opencode plugin list
```

Ask OpenCode: "Have Codex reply with exactly PONG and use no tools." You get a task ID first, then a completion message with `PONG`.

## Usage examples

```text
Have Codex review the current uncommitted changes and report only real issues.
```

```text
Ask Codex for an alternative implementation of this function, paste the result back, and do not modify my files.
```

```text
@codex Read src/auth.ts, explain the login flow, and list possible security issues.
```

```text
Ask Codex again on cdx_xxx: translate your previous answer into Chinese.
```

```text
Is that Codex task done? Include its subagent states.
```

## TUI status panel

The package includes a TUI part with a status panel command (restart OpenCode once so the CLI loads the TUI part; `/reload` only reloads the server):

- Search **Codex 任务状态面板** in the command palette
- Or type `/codex-status` (aliases: `/codex-tasks`, `/codex-panel`)

The panel shows every Codex task with state, elapsed time, ACP version, recent progress, background work, Codex subagents, errors, and the full result. Data comes from the same server RPC as the `codex_status` tool.

## OpenCode Desktop panel

The package also ships a GUI part (`./gui-experimental`):

- A **composer pill** above the input box shows the current session's Codex task count and state; click it to see each task, click a row to open the panel
- A **Codex Tasks** tab appears in the session side region (also available from the side region's `+` menu)
- Search **Open Codex tasks** in the command palette, or use `/codex-status`
- The panel refreshes every 2 seconds and shows state, elapsed time, progress, background work, subagents, errors, and results

The GUI is a prebuilt bundle (`dist/gui-experimental.cjs`). Source is `src/gui.tsx`, built with the Vite preset:

```bash
npm install
npx vite build
```

Rebuild after GUI changes; Desktop reloads the GUI when the bundle changes. Dev dependencies (`vite`, `vite-plugin-solid`, `solid-js`, `@opencode/plugin`) are build-only — the SDK is provided by Desktop at runtime.

> The GUI loads from the global `opencode.json(c)` plugin list, so keep the plugin globally configured (the discovery directory works too).

## Tool parameters

| Tool | Parameter | Description |
| --- | --- | --- |
| `codex_delegate` | `task` (required) | Full task or question for Codex |
| | `cwd` | Absolute working directory; defaults to the current OpenCode location |
| | `mode` | `read-only` / `workspace-write` / `agent` / `agent-full-access` |
| | `timeoutMs` | 1000–3600000, default 600000 |
| `codex_status` | `taskId` | Show full result for one task; omit to list this session's tasks |
| | `all` | List tasks from all sessions |
| `codex_send` | `taskId`, `message` | Follow up on a completed task, reusing the same Codex session |
| `codex_cancel` | `taskId` | Cancel a running task |

> Each `codex_delegate` creates a fresh session with no prior context. Use `codex_send` for a continuing conversation.

## Configuration

Environment variables (set before the OpenCode service starts; a running background service does not pick up new shell variables):

| Variable | Default | Description |
| --- | --- | --- |
| `CODEX_ACP_COMMAND` | `codex-acp` | Adapter command |
| `CODEX_ACP_ARGS` | empty | Extra arguments, whitespace separated |
| `CODEX_ACP_APPROVAL` | `ask` | `ask` forwards permission requests to OpenCode; `auto` allows all |
| `CODEX_ACP_TIMEOUT_MS` | `600000` | Default timeout in milliseconds |
| `CODEX_ACP_DEBUG` | unset | `1` forwards adapter stderr to the OpenCode log |

When loaded via `plugins`, the same values can be passed as options (`command`, `args`, `approval`, `timeoutMs`, `env`); `ctx.options` takes precedence.

Example with npx:

```jsonc
{
  "plugins": [
    {
      "package": "./opencode-codex-acp",
      "options": {
        "command": "npx",
        "args": ["-y", "@agentclientprotocol/codex-acp"],
        "approval": "ask"
      }
    }
  ]
}
```

## Permissions and safety

Codex permission requests map to OpenCode's `codex` action (both ACP v2 `subject.tool_call` and v1 `toolCall` are handled):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "permissions": [
    { "action": "codex", "resource": "*", "effect": "ask" }
  ]
}
```

- OpenCode's default base policy allows all actions, so requests are auto-approved unless you add a rule.
- `approval: "auto"` bypasses prompts entirely — only use it in trusted environments.
- On the v1 fallback, `fs/read_text_file` and `fs/write_text_file` paths are confined to the session `cwd`; on v2 Codex handles files in its own sandbox.
- No API keys are stored by the plugin; authentication belongs to `codex-acp`.
- Cancellation sends `session/cancel` as a notification (v2) and closes the session; plugin unload cleans up adapter processes.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Tools missing | Ensure `index.js` exists, then `/reload` or `opencode service restart` |
| Task stuck running | Use `codex_status <taskId>` to see if it waits on permission or background work; then `codex_cancel` |
| `codex-acp exited` | Run `codex-acp` in a terminal to check installation/auth; stderr is included |
| Auth failure | Set `CODEX_API_KEY` / `OPENAI_API_KEY` or run `codex login` |
| Constant timeouts | Increase `timeoutMs` or `CODEX_ACP_TIMEOUT_MS` |
| Raw protocol needed | Set `CODEX_ACP_DEBUG=1` and restart the OpenCode service |
| Session expired for follow-up | Submit a new `codex_delegate`; idle sessions are recycled after 30 minutes or 8 live sessions |

## Development

```bash
git clone https://github.com/HY031116/opencode-codex-acp.git
cd opencode-codex-acp
node --check index.js
node --check acp-client.js
```

OpenCode hot-reloads saved changes; use `/reload` if needed. Issues and PRs are welcome.

## License

[MIT](LICENSE)
