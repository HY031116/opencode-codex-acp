# opencode-codex-acp

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![OpenCode](https://img.shields.io/badge/OpenCode-v2-00B3B8)](https://opencode.ai)
[![ACP](https://img.shields.io/badge/ACP-v1-blueviolet)](https://agentclientprotocol.com)

让 [OpenCode](https://opencode.ai) 指挥 [OpenAI Codex](https://github.com/openai/codex) 协作的插件。

[English README](README.en.md) · [变更记录](CHANGELOG.md)

## 它解决什么问题

OpenCode 自带的 `opencode acp` 是让 **OpenCode 当 agent**，供 Zed 这类客户端调用。但如果你想在 OpenCode 里让模型把任务交给 Codex，缺的是反方向的一条链路：**OpenCode 当 ACP 客户端，Codex 当 agent**。

本插件补上这条链路：它启动本地 `codex-acp` 适配器，把任务发进一个独立的 Codex 会话，再把 Codex 的回答、工具进度和权限请求带回 OpenCode。

```text
OpenCode 模型
    │  调用 codex_delegate
    ▼
插件（ACP 客户端）
    │  stdio / NDJSON JSON-RPC
    ▼
codex-acp 适配器 ──► Codex CLI ──► 读写文件 / 执行命令 / 回答问题
    │  agent_message_chunk / tool_call / request_permission
    ▼
结果回到 OpenCode 会话
```

## 特性

- **工具 `codex_delegate`**：模型按需委托任务，拿到 Codex 的完整回答。
- **子代理 `codex`**：专门的转发代理，适合用 `@codex` 或子代理方式调用。
- **权限转发**：Codex 的文件/命令权限请求走 OpenCode 的权限系统，可逐次确认或统一放行。
- **进度可见**：Codex 的工具调用标题会作为 OpenCode 工具进度显示。
- **安全边界**：Codex 的文件读写被限制在指定工作目录内；取消会话会一并结束适配器子进程。
- **超时与取消**：默认 10 分钟超时，中断 OpenCode 会话会发送 `session/cancel`。
- **零第三方依赖**：只用 Node 内置模块实现 ACP v1 客户端。

## 前置条件

| 要求 | 说明 |
| --- | --- |
| OpenCode v2 | 使用 V2 插件 API，V1 插件 API 不兼容 |
| Node.js | 运行 `codex-acp` 需要；建议 Node 20+ |
| `codex-acp` | 本地可执行文件，见下方安装步骤 |
| Codex 登录 | ChatGPT 订阅登录，或 `CODEX_API_KEY` / `OPENAI_API_KEY` |

## 快速开始

### 1. 安装并登录 Codex 适配器

```bash
npm install -g @agentclientprotocol/codex-acp
codex-acp --version
```

登录二选一：

```bash
# 方式 A：ChatGPT 订阅
codex login

# 方式 B：API Key
export CODEX_API_KEY=sk-...    # Windows PowerShell: $env:CODEX_API_KEY="sk-..."
```

验证适配器可用：

```bash
codex-acp --version
```

### 2. 安装插件

**方式 A：克隆到全局插件目录（推荐）**

```bash
git clone https://github.com/HY031116/opencode-codex-acp.git \
  ~/.config/opencode/plugins/codex-acp
```

Windows PowerShell：

```powershell
git clone https://github.com/HY031116/opencode-codex-acp.git `
  "$env:USERPROFILE\.config\opencode\plugins\codex-acp"
```

OpenCode 会自动发现 `~/.config/opencode/plugins/` 下的目录并热加载，不需要改配置文件。

**方式 B：让 OpenCode 管理 Git 插件**

```bash
opencode plugin add github:HY031116/opencode-codex-acp
```

**方式 C：显式配置**

见 [`examples/opencode.jsonc`](examples/opencode.jsonc)。这种情况下请把仓库放在自动发现路径之外（例如 `~/opencode-codex-acp`），避免重复加载。

### 3. 验证

```bash
opencode plugin list
```

然后在 OpenCode 里说一句：“让 Codex 只回复 PONG，不要调用任何工具。” 正常会看到返回 `PONG`。

## 使用示例

直接在对话里提出需求，模型自行决定是否委托：

```text
让 Codex 独立审查一下当前未提交的改动，只报告真正的问题。
```

```text
让 Codex 用另一种实现写一个函数，把结果贴回来，不要改我的文件。
```

也可以显式使用子代理：

```text
@codex 阅读 src/auth.ts，解释登录流程，并列出可能的安全问题。
```

## 工具参数

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `task` | string | 是 | 交给 Codex 的完整任务或问题 |
| `cwd` | string | 否 | 绝对工作目录；默认当前 OpenCode 会话目录 |
| `mode` | enum | 否 | `read-only` / `workspace-write` / `agent` / `agent-full-access` |
| `timeoutMs` | number | 否 | 1000–3600000，默认 600000（10 分钟） |

> 每次调用都会创建**新的 Codex 会话**，不会沿用上一次的上下文。需要背景信息时请写进 `task`。

## 配置

环境变量（需在 OpenCode 服务启动前设置；后台服务不会读取新 shell 的环境变量）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CODEX_ACP_COMMAND` | `codex-acp` | 适配器命令 |
| `CODEX_ACP_ARGS` | 空 | 附加参数，空格分隔 |
| `CODEX_ACP_APPROVAL` | `ask` | `ask` 转发权限请求给 OpenCode；`auto` 全部允许 |
| `CODEX_ACP_TIMEOUT_MS` | `600000` | 默认超时（毫秒） |
| `CODEX_ACP_DEBUG` | 未设置 | `1` 时把适配器 stderr 写入 OpenCode 日志 |

使用 `plugins` 显式加载时可传同名 options（`command` / `args` / `approval` / `timeoutMs` / `env`），`ctx.options` 优先于环境变量。

用 npx 运行适配器的例子：

```jsonc
{
  "plugins": [
    {
      "package": "./opencode-codex-acp",
      "options": {
        "command": "npx",
        "args": ["-y", "@agentclientprotocol/codex-acp"],
        "approval": "ask",
        "timeoutMs": 600000
      }
    }
  ]
}
```

## 权限与安全

Codex 发起的工具权限请求会被转成 OpenCode 的 `codex` action，走正常权限流程：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "permissions": [
    { "action": "codex", "resource": "*", "effect": "ask" }
  ]
}
```

- OpenCode 默认基础策略是 `{ "action": "*", "resource": "*", "effect": "allow" }`，所以不配置时权限请求会自动放行。
- 加上上面的规则后每次都会询问；`approval: "auto"` 会完全绕过询问，请只在可信环境使用。
- Codex 通过 `fs/read_text_file` / `fs/write_text_file` 访问文件时，路径会被限制在会话 `cwd` 内，越界请求直接报错。
- 插件不会保存 API Key；认证完全交给 `codex-acp` 和 Codex 自身。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 找不到 `codex_delegate` 工具 | 确认插件目录里有 `index.js`，执行 `/reload` 或 `opencode service restart` |
| `codex-acp exited` | 终端直接运行 `codex-acp`，确认已安装且已登录；错误信息会附带 stderr |
| 认证失败 | 设置 `CODEX_API_KEY` / `OPENAI_API_KEY`，或执行 `codex login` |
| 调用一直超时 | 调大 `timeoutMs` 或 `CODEX_ACP_TIMEOUT_MS` |
| 想看协议原始报文 | 设置 `CODEX_ACP_DEBUG=1` 后重启 OpenCode 服务 |
| Codex 改到了工作区外的文件 | 不要使用 `agent-full-access`；保持 `cwd` 明确并配合权限规则 |

## 目录结构

```text
.
├── index.js          # 插件入口：工具、子代理、权限与进度处理
├── acp-client.js     # 最小 ACP v1 stdio 客户端
├── package.json
├── examples/
│   └── opencode.jsonc
├── README.md
├── README.en.md
├── CHANGELOG.md
└── LICENSE
```

## 开发

```bash
git clone https://github.com/HY031116/opencode-codex-acp.git
cd opencode-codex-acp
node --check index.js
node --check acp-client.js
```

改动保存后 OpenCode 会自动热加载；必要时用 `/reload`。欢迎提交 issue 和 PR。

## 许可证

[MIT](LICENSE)
