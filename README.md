# opencode-codex-acp

让 [OpenCode](https://opencode.ai) 反过来**指挥** [OpenAI Codex](https://github.com/openai/codex) 协作的插件。

插件作为 ACP（Agent Client Protocol）**客户端**，启动本地 `codex-acp` 适配器，在独立会话里把任务交给 Codex，再把结果带回 OpenCode。

> 方向与 `opencode acp` 相反：
> - `opencode acp`：OpenCode 当 agent，供 Zed 等客户端调用。
> - 本插件：OpenCode 当 client，调用 Codex agent。

## 能力

| 类型 | 名称 | 用途 |
| --- | --- | --- |
| 工具 | `codex_delegate` | 模型按需把任务交给 Codex，返回 Codex 最终回答 |
| 子代理 | `codex` | 只负责转发任务给 `codex_delegate` 并原样回传结果 |

安装后可以直接说“让 Codex 做 XXX”，模型会调用工具；也可以在对话里使用 `codex` 子代理。

## 前置条件

1. 安装 Node.js 与 `codex-acp`（二选一）：
   ```bash
   npm install -g @agentclientprotocol/codex-acp
   # 或：npx -y @agentclientprotocol/codex-acp（把 CODEX_ACP_COMMAND 设为 npx，CODEX_ACP_ARGS 设为 -y @agentclientprotocol/codex-acp）
   ```
2. Codex 已登录：ChatGPT 订阅登录，或设置 `CODEX_API_KEY` / `OPENAI_API_KEY`。
3. OpenCode v2（本插件使用 V2 插件 API；V1 不可用）。

插件本身零第三方依赖，只用 Node 内置模块实现 ACP v1 的 stdio JSON-RPC 客户端。

## 安装

### 方式一：克隆到全局插件目录

```bash
git clone https://github.com/HY031116/opencode-codex-acp.git \
  ~/.config/opencode/plugins/codex-acp
```

Windows PowerShell：

```powershell
git clone https://github.com/HY031116/opencode-codex-acp.git `
  "$env:USERPROFILE\.config\opencode\plugins\codex-acp"
```

OpenCode 会自动发现 `~/.config/opencode/plugins/` 下的插件目录并热加载。可用 `opencode plugin list` 确认，或用 `/reload` 强制重载。

### 方式二：让 OpenCode 管理 Git 插件

```bash
opencode plugin add github:HY031116/opencode-codex-acp
```

### 方式三：显式配置

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-codex-acp",
      "options": { "approval": "ask" }
    }
  ]
}
```

若用方式三，请把目录放在自动发现路径之外（例如 `~/opencode-codex-acp`），避免重复加载。

## 使用

工具参数：

```ts
codex_delegate({
  task: string,                 // 必填，完整任务/问题
  cwd?: string,                 // 可选，绝对路径；默认当前 OpenCode 工作目录
  mode?: "read-only" | "workspace-write" | "agent" | "agent-full-access",
  timeoutMs?: number,           // 1000-3600000，默认 600000
})
```

- 每次调用创建**新的 Codex 会话**，不复用上下文；需要连续任务时把背景写进 `task`。
- Codex 的文件读写被限制在 `cwd` 内，防止适配器写到工作区之外。
- Codex 的工具调用标题会通过工具进度显示在 OpenCode 里。
- 中断 OpenCode 会话会发送 `session/cancel`，并结束适配器子进程。

## 配置

环境变量（在启动 OpenCode 服务前设置）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CODEX_ACP_COMMAND` | `codex-acp` | 适配器命令 |
| `CODEX_ACP_ARGS` | 空 | 空格分隔的附加参数 |
| `CODEX_ACP_APPROVAL` | `ask` | `ask`：权限请求转发给 OpenCode；`auto`：全部允许 |
| `CODEX_ACP_TIMEOUT_MS` | `600000` | 默认超时 |
| `CODEX_ACP_DEBUG` | 未设置 | `1` 时把适配器 stderr 打到 OpenCode 日志 |

通过 `plugins` 显式加载时也可以传同名 options（`command` / `args` / `approval` / `timeoutMs` / `env`），`ctx.options` 优先于环境变量。

## 权限

Codex 发起的工具权限请求会转成 OpenCode 的 `codex` action，走正常权限流程：

```jsonc
{
  "permissions": [
    { "action": "codex", "resource": "*", "effect": "ask" }
  ]
}
```

OpenCode 默认基础策略是 `{ "action": "*", "resource": "*", "effect": "allow" }`，所以不配置时 Codex 的权限请求会自动放行。加上上面的规则后每次都会询问；`auto` 模式则完全绕过询问。

## 故障排查

- 工具不存在：确认插件目录里有 `index.js`，执行 `/reload` 或 `opencode service restart`。
- 报 `codex-acp exited` 或认证错误：先在终端直接运行 `codex-acp`，确认已登录；再看错误里附带的 stderr。
- 想看原始报文：设置 `CODEX_ACP_DEBUG=1` 后重启 OpenCode 服务（后台服务不会读取新 shell 的环境变量）。
- 超时：调大 `timeoutMs` 或 `CODEX_ACP_TIMEOUT_MS`。

## 实现说明

`acp-client.js` 是一个最小的 ACP v1 客户端：spawn `codex-acp` 子进程，通过 stdin/stdout 交换换行分隔的 JSON-RPC 2.0 消息，处理 `initialize`、`session/new`、`session/prompt`、`session/cancel`，以及客户端侧的 `session/request_permission`、`fs/read_text_file`、`fs/write_text_file`。

`index.js` 把这些能力包装成 OpenCode V2 的 `ctx.tool.transform` 和 `ctx.agent.transform`。

## License

MIT
