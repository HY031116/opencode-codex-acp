# opencode-codex-acp

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![OpenCode](https://img.shields.io/badge/OpenCode-v2-00B3B8)](https://opencode.ai)
[![ACP](https://img.shields.io/badge/ACP-v1-blueviolet)](https://agentclientprotocol.com)

An [OpenCode](https://opencode.ai) plugin that lets the model delegate work to [OpenAI Codex](https://github.com/openai/codex) over the Agent Client Protocol.

[中文 README](README.md) · [Changelog](CHANGELOG.md)

## Why

OpenCode's built-in `opencode acp` makes **OpenCode an agent** for editors like Zed. The opposite direction is missing: using Codex as an agent from inside OpenCode.

This plugin fills that gap. It acts as an **ACP client**, spawns the local `codex-acp` adapter, delegates tasks into a fresh Codex session, and streams answers, tool progress, and permission requests back into OpenCode.

```text
OpenCode model
    │  calls codex_delegate
    ▼
Plugin (ACP client)
    │  stdio / NDJSON JSON-RPC
    ▼
codex-acp adapter ──► Codex CLI ──► read/write files, run commands, answer
    │  agent_message_chunk / tool_call / request_permission
    ▼
Answer returns to the OpenCode session
```

## Features

- **`codex_delegate` tool** — hand a task to Codex and get its full answer.
- **`codex` subagent** — a dedicated dispatcher that relays the task verbatim.
- **Permission forwarding** — Codex permission requests go through OpenCode's permission system.
- **Visible progress** — Codex tool-call titles show as OpenCode tool progress.
- **Safety bounds** — file operations are confined to the chosen working directory; cancelling the session kills the adapter process.
- **Timeout and cancellation** — 10-minute default, `session/cancel` on session interrupt.
- **Zero third-party dependencies** — a minimal ACP v1 client built on Node built-ins.

## Requirements

| Requirement | Notes |
| --- | --- |
| OpenCode v2 | Uses the V2 plugin API; V1 is not compatible |
| Node.js | Needed by `codex-acp`; Node 20+ recommended |
| `codex-acp` | Locally executable adapter, see below |
| Codex auth | ChatGPT sign-in, `CODEX_API_KEY`, or `OPENAI_API_KEY` |

## Quick start

### 1. Install and authenticate the adapter

```bash
npm install -g @agentclientprotocol/codex-acp
codex-acp --version
```

Sign in either with ChatGPT (`codex login`) or an API key:

```bash
export CODEX_API_KEY=sk-...   # PowerShell: $env:CODEX_API_KEY="sk-..."
```

### 2. Install the plugin

**A. Clone into the global plugin directory (recommended)**

```bash
git clone https://github.com/HY031116/opencode-codex-acp.git \
  ~/.config/opencode/plugins/codex-acp
```

PowerShell:

```powershell
git clone https://github.com/HY031116/opencode-codex-acp.git `
  "$env:USERPROFILE\.config\opencode\plugins\codex-acp"
```

OpenCode discovers directories under `~/.config/opencode/plugins/` automatically and hot-reloads them. No config edit needed.

**B. Let OpenCode manage it as a Git plugin**

```bash
opencode plugin add github:HY031116/opencode-codex-acp
```

**C. Explicit configuration**

See [`examples/opencode.jsonc`](examples/opencode.jsonc). Keep the repo outside the auto-discovered path in this case to avoid duplicate loading.

### 3. Verify

```bash
opencode plugin list
```

Then ask OpenCode: "Ask Codex to reply with exactly PONG and use no tools." You should get `PONG` back.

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

## Tool parameters

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `task` | string | yes | Full task or question for Codex |
| `cwd` | string | no | Absolute working directory; defaults to the current OpenCode location |
| `mode` | enum | no | `read-only` / `workspace-write` / `agent` / `agent-full-access` |
| `timeoutMs` | number | no | 1000–3600000, default 600000 (10 min) |

> Each call creates a **new Codex session** with no prior context. Include background in `task`.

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

Example using npx:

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

Codex permission requests are mapped to OpenCode's `codex` action:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "permissions": [
    { "action": "codex", "resource": "*", "effect": "ask" }
  ]
}
```

- OpenCode's default base policy allows everything, so requests are auto-approved unless you add a rule.
- `approval: "auto"` bypasses prompts entirely — only use it in trusted environments.
- `fs/read_text_file` and `fs/write_text_file` paths are confined to the session `cwd`; out-of-workspace access fails.
- The plugin never stores API keys; authentication belongs to `codex-acp`.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `codex_delegate` is missing | Ensure `index.js` exists, then run `/reload` or `opencode service restart` |
| `codex-acp exited` | Run `codex-acp` in a terminal to check installation and auth; stderr is included in the error |
| Auth failure | Set `CODEX_API_KEY` / `OPENAI_API_KEY` or run `codex login` |
| Constant timeouts | Increase `timeoutMs` or `CODEX_ACP_TIMEOUT_MS` |
| Raw protocol needed | Set `CODEX_ACP_DEBUG=1` and restart the OpenCode service |
| Edits outside the workspace | Avoid `agent-full-access`; set an explicit `cwd` and permission rules |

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
