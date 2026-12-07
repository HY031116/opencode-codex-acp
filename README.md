# opencode-codex-acp

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![OpenCode](https://img.shields.io/badge/OpenCode-v2-00B3B8)](https://opencode.ai)
[![ACP v2](https://img.shields.io/badge/ACP-v2-blueviolet)](https://agentclientprotocol.com/protocol/v2/overview)

让 [OpenCode](https://opencode.ai) 指挥 [OpenAI Codex](https://github.com/openai/codex) 协作的插件，基于最新的 **Agent Client Protocol v2**。

[English README](README.en.md) · [变更记录](CHANGELOG.md)

## 它解决什么问题

OpenCode 自带的 `opencode acp` 是让 **OpenCode 当 agent**，供 Zed 这类客户端调用。本插件补上反方向：**OpenCode 当 ACP 客户端，Codex 当 agent**。

插件启动本地 `codex-acp` 适配器，使用 ACP v2 语义：

- `session/prompt` 只表示消息已插入，**完成**靠 `state_update: idle` + `stopReason` 判定；
- `state_update.background` 上报 Codex 的后台终端/工具调用/子会话；
- Codex 派生的 agent 以原生 `subagent_update` 子会话形式上报；
- 适配器不支持 v2 时自动回退到 ACP v1（此时按 prompt 响应判定完成）。

```text
OpenCode 模型 ──codex_delegate──► 插件（ACP 客户端，后台任务） ──stdio JSON-RPC──► codex-acp ──► Codex
                                        │  state_update: running / idle
                                        │  subagent_update / background / permission
                                        ▼
                              完成消息注入 OpenCode 会话
```

## 能力

| 类型 | 名称 | 用途 |
| --- | --- | --- |
| 工具 | `codex_delegate` | 提交任务，立即返回任务 ID，Codex 后台执行 |
| 工具 | `codex_status` | 查询状态、耗时、后台工作、Codex 子代理和结果 |
| 工具 | `codex_send` | 对同一 Codex 会话继续追问（保留上下文） |
| 工具 | `codex_cancel` | 取消运行中的任务 |
| 子代理 | `codex` | 转发任务给 `codex_delegate`，并把完成消息原样回传 |

任务完成后会有一条 `[Codex 后台任务 ...]` 消息注入发起会话，模型据此向你汇报结果，不需要轮询。

## 前置条件

| 要求 | 说明 |
| --- | --- |
| OpenCode v2 | 使用 V2 插件 API，V1 不兼容 |
| Node.js | 运行 `codex-acp` 需要，建议 Node 20+ |
| `codex-acp` | 本地可执行文件，见下方安装 |
| Codex 登录 | ChatGPT 登录，或 `CODEX_API_KEY` / `OPENAI_API_KEY` |

插件零第三方依赖，只用 Node 内置模块实现 ACP 客户端。

## 快速开始

### 1. 安装并登录适配器

```bash
npm install -g @agentclientprotocol/codex-acp
codex-acp --version
```

登录方式二选一：

```bash
codex login                       # ChatGPT 订阅
export CODEX_API_KEY=sk-...       # PowerShell: $env:CODEX_API_KEY="sk-..."
```

### 2. 安装插件

克隆到全局插件目录（推荐，OpenCode 自动发现并热加载）：

```bash
git clone https://github.com/HY031116/opencode-codex-acp.git \
  ~/.config/opencode/plugins/codex-acp
```

Windows PowerShell：

```powershell
git clone https://github.com/HY031116/opencode-codex-acp.git `
  "$env:USERPROFILE\.config\opencode\plugins\codex-acp"
```

其他方式：`opencode plugin add github:HY031116/opencode-codex-acp`，或参考 [`examples/opencode.jsonc`](examples/opencode.jsonc) 显式配置。

### 3. 验证

```bash
opencode plugin list
```

在 OpenCode 里说：“让 Codex 只回复 PONG，不要调用工具。” 会先拿到任务 ID，几秒后收到带 `PONG` 的完成消息。

## 使用示例

```text
让 Codex 审查当前未提交的改动，只报告真正的问题。
```

```text
让 Codex 用另一种实现写一个函数，把结果贴回来，不要改我的文件。
```

```text
@codex 阅读 src/auth.ts，解释登录流程，并列出可能的安全问题。
```

追问同一个任务（先问模型要任务 ID，或用 `codex_status` 查）：

```text
请基于 cdx_xxx 继续问 Codex：把刚才的回答改成中文。
```

状态查询：

```text
Codex 那个任务跑完了吗？把它的子代理状态也列出来。
```

## TUI 状态面板

插件带 TUI 部分，在终端界面里提供一个状态面板命令（需要重启 OpenCode 让 CLI 加载 TUI 部分；`/reload` 只重载服务端）：

- 命令面板里搜索 **Codex 任务状态面板**
- 或直接输入 `/codex-status`（别名 `/codex-tasks`、`/codex-panel`）

面板会显示所有 Codex 任务的状态、耗时、ACP 版本、最近进度、后台工作、Codex 子代理、错误和完整结果。数据来自服务端 RPC，和 `codex_status` 工具一致。

## OpenCode Desktop 面板

插件也带 GUI 部分（`./gui-experimental`）：

- **输入框上方常驻状态胶囊**：显示当前会话的 Codex 任务数与运行状态；点开可看每个任务，点任务行直接打开面板
- 侧边栏会出现 **Codex 任务** 面板（也可从侧边栏 `+` 菜单打开）
- 命令面板搜索 **Open Codex tasks**，或在输入框用 `/codex-status`
- 面板每 2 秒刷新一次，显示状态、耗时、进度、后台工作、子代理、错误和结果

GUI 是预构建 bundle（`dist/gui-experimental.cjs`）。源码在 `src/gui.tsx`，用 Vite preset 构建：

```bash
npm install
npx vite build
```

改动 GUI 后重新构建即可；Desktop 检测到 bundle 变化会重载 GUI。开发依赖（`vite`、`vite-plugin-solid`、`solid-js`、`@opencode/plugin`）只在构建时需要，不会进入运行时——GUI 运行时由 Desktop 提供 SDK。

> GUI 从全局 `opencode.json(c)` 的插件列表加载，所以该插件要在全局配置里（自动发现目录也满足）。

## 工具参数

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `codex_delegate` | `task` (必填) | 交给 Codex 的完整任务/问题 |
| | `cwd` | 绝对工作目录，默认当前 OpenCode 会话目录 |
| | `mode` | `read-only` / `workspace-write` / `agent` / `agent-full-access` |
| | `timeoutMs` | 1000–3600000，默认 600000 |
| `codex_status` | `taskId` | 指定任务则显示完整结果；省略则列出本会话任务 |
| | `all` | 列出所有会话的任务 |
| `codex_send` | `taskId`, `message` | 对已完成的任务继续追问，复用同一 Codex 会话 |
| `codex_cancel` | `taskId` | 取消运行中的任务 |

> 每次 `codex_delegate` 创建新会话且不继承上下文；需要连续对话请用 `codex_send`。

## 配置

环境变量（在 OpenCode 服务启动前设置；后台服务不会读取新 shell 的变量）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CODEX_ACP_COMMAND` | `codex-acp` | 适配器命令 |
| `CODEX_ACP_ARGS` | 空 | 附加参数，空格分隔 |
| `CODEX_ACP_APPROVAL` | `ask` | `ask` 转发权限请求给 OpenCode；`auto` 全部允许 |
| `CODEX_ACP_TIMEOUT_MS` | `600000` | 默认超时（毫秒） |
| `CODEX_ACP_DEBUG` | 未设置 | `1` 把适配器 stderr 写入 OpenCode 日志 |

通过 `plugins` 显式加载时可传同名 options（`command` / `args` / `approval` / `timeoutMs` / `env`），`ctx.options` 优先。

用 npx 运行适配器：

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

## 权限与安全

Codex 的权限请求会转成 OpenCode 的 `codex` action（兼容 ACP v2 的 `subject.tool_call` 和 v1 的 `toolCall`）：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "permissions": [
    { "action": "codex", "resource": "*", "effect": "ask" }
  ]
}
```

- OpenCode 默认基础策略允许所有 action，不配置时 Codex 权限请求会自动放行；加上面规则才能每次询问。
- `approval: "auto"` 完全绕过询问，请只在可信环境使用。
- v1 回退时，Codex 的 `fs/read_text_file` / `fs/write_text_file` 路径被限制在会话 `cwd` 内；v2 下文件由 Codex 在自己的沙箱内处理。
- 插件不保存 API Key；认证交给 `codex-acp`。
- 取消任务时按 v2 规范发送 `session/cancel`（通知）并关闭会话；插件卸载会清理所有适配器进程。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 找不到 `codex_delegate` 等工具 | 确认插件目录有 `index.js`，执行 `/reload` 或 `opencode service restart` |
| 任务一直显示运行中 | 用 `codex_status <taskId>` 看是否卡在权限请求或后台工作；必要时 `codex_cancel` |
| `codex-acp exited` | 终端直接运行 `codex-acp` 检查安装与登录；错误信息附带 stderr |
| 认证失败 | 设置 `CODEX_API_KEY` / `OPENAI_API_KEY` 或执行 `codex login` |
| 一直超时 | 调大 `timeoutMs` 或 `CODEX_ACP_TIMEOUT_MS` |
| 想看协议报文 | 设置 `CODEX_ACP_DEBUG=1` 后重启 OpenCode 服务 |
| 会话过期无法追问 | 重新 `codex_delegate`；空闲 30 分钟或超过 8 个会话后会自动回收 |

## 目录结构

```text
.
├── index.js          # 插件入口：四个工具、子代理、任务注册表、状态机
├── acp-client.js     # ACP v2（含 v1 回退）stdio 客户端
├── rpc.js            # 服务端 / TUI / GUI 共享 RPC 契约
├── tui.js            # TUI 状态面板命令
├── src/gui.tsx       # Desktop GUI 面板源码
├── vite.config.ts    # GUI bundle 构建配置
├── dist/gui-experimental.cjs  # 预构建 GUI bundle
├── package.json
├── examples/opencode.jsonc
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
npm install
npx vite build   # 修改 src/gui.tsx 后重建 GUI bundle
```

改动保存后 OpenCode 自动热加载，必要时 `/reload`；GUI 重建后 Desktop 会自动重载。欢迎 issue 和 PR。

## 许可证

[MIT](LICENSE)
