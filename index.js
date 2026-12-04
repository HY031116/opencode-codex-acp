/**
 * OpenCode V2 plugin: delegate work to OpenAI Codex through ACP.
 *
 * OpenCode normally exposes itself as an ACP agent (`opencode acp`). This
 * plugin does the opposite: it acts as an ACP *client*, spawns the local
 * `codex-acp` adapter as a child process, and gives the model a tool plus a
 * subagent that can hand a task to Codex and return its answer.
 *
 * Configuration (env vars; `ctx.options` wins when the plugin is loaded from
 * an explicit entry in opencode.json):
 *   CODEX_ACP_COMMAND   adapter command, default "codex-acp"
 *   CODEX_ACP_ARGS      space separated extra arguments
 *   CODEX_ACP_APPROVAL  "ask" (default, route ACP permission requests through
 *                       OpenCode's permission system) or "auto"
 *   CODEX_ACP_TIMEOUT_MS  per-delegation timeout, default 600000
 *   CODEX_ACP_DEBUG     "1" forwards adapter stderr to the OpenCode log
 */
import fs from "node:fs/promises"
import path from "node:path"
import { AcpClient } from "./acp-client.js"

const PLUGIN_ID = "opencode-codex-acp"

const TOOL_DESCRIPTION =
  "Delegate a coding task to OpenAI Codex in the current workspace over ACP. " +
  "Codex gets its own session and can read/edit files and run commands there. " +
  "Use it for a second implementation, an independent review, or work you want " +
  "a separate agent to do. Permissions requested by Codex are forwarded to " +
  "OpenCode. Returns Codex's final answer."

const AGENT_SYSTEM = `You are the Codex bridge subagent.
Your only job is to forward the user's task to the ${"`codex_delegate`"} tool, unchanged and in full, then report Codex's answer back verbatim.
Rules:
- Do not solve the task yourself and do not replace Codex with your own implementation.
- Do not trim file paths, commands, errors, or code from Codex's output.
- If delegation fails, report the exact error message instead of guessing a result.
- If the task is ambiguous, pass the ambiguity to Codex rather than inventing details.`

function asString(value, fallback) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback
}

function asNumber(value, fallback) {
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function asArgs(value) {
  if (Array.isArray(value)) return value.map(String)
  if (typeof value === "string" && value.trim()) return value.trim().split(/\s+/)
  return []
}

function combineAbort(signals) {
  const list = signals.filter(Boolean)
  if (list.length === 0) return undefined
  if (typeof AbortSignal.any === "function") return AbortSignal.any(list)
  const controller = new AbortController()
  for (const signal of list) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}

function resolveInside(root, candidate) {
  if (typeof candidate !== "string" || !candidate) {
    throw new Error("codex-acp requested a file path but none was provided")
  }
  const absolute = path.isAbsolute(candidate)
    ? path.resolve(candidate)
    : path.resolve(root, candidate)
  const relative = path.relative(root, absolute)
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`codex-acp tried to access a path outside the workspace: ${candidate}`)
  }
  return absolute
}

export default {
  id: PLUGIN_ID,
  async setup(ctx) {
    const options = ctx.options ?? {}
    const command = asString(options.command, process.env.CODEX_ACP_COMMAND || "codex-acp")
    const args = options.args !== undefined
      ? asArgs(options.args)
      : asArgs(process.env.CODEX_ACP_ARGS)
    const approval = asString(options.approval, process.env.CODEX_ACP_APPROVAL || "ask")
    const defaultTimeout = Math.max(
      1000,
      Math.min(asNumber(options.timeoutMs ?? process.env.CODEX_ACP_TIMEOUT_MS, 600000), 3600000),
    )
    const env = options.env && typeof options.env === "object" ? options.env : {}
    const debug = process.env.CODEX_ACP_DEBUG === "1"

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "codex_delegate",
        description: TOOL_DESCRIPTION,
        input: {
          type: "object",
          properties: {
            task: {
              type: "string",
              description: "The full task or question to hand to Codex.",
            },
            cwd: {
              type: "string",
              description: "Optional absolute workspace directory. Defaults to the current OpenCode location.",
            },
            mode: {
              type: "string",
              enum: ["read-only", "workspace-write", "agent", "agent-full-access"],
              description: "Optional Codex sandbox/approval mode for the delegated session.",
            },
            timeoutMs: {
              type: "number",
              description: "Optional timeout in milliseconds (1000-3600000).",
            },
          },
          required: ["task"],
          additionalProperties: false,
        },
        execute: async (input, toolCtx) => {
          const task = typeof input.task === "string" ? input.task.trim() : ""
          if (!task) throw new Error("task must not be empty")

          const cwd = input.cwd
            ? path.resolve(String(input.cwd))
            : path.resolve(ctx.location?.directory || process.cwd())
          const mode = typeof input.mode === "string" && input.mode ? input.mode : undefined
          const timeout = Math.max(1000, Math.min(asNumber(input.timeoutMs, defaultTimeout), 3600000))
          const parentSignal = toolCtx?.signal

          const chunks = []
          let lastTitle = ""
          const client = new AcpClient({
            command,
            args,
            cwd,
            env,
            onUpdate: (update) => {
              if (!update) return
              if (update.sessionUpdate === "agent_message_chunk") {
                if (update.content?.type === "text" && update.content.text) {
                  chunks.push(update.content.text)
                }
                return
              }
              if (
                update.sessionUpdate === "tool_call" ||
                update.sessionUpdate === "tool_call_update"
              ) {
                const title = update.title || update.toolCallId
                if (title && title !== lastTitle) {
                  lastTitle = title
                  toolCtx?.progress?.({ status: `Codex: ${title}` })
                }
              }
            },
            onPermission: async (params) => {
              const title = params.toolCall?.title || "Codex 工具调用"
              const options = Array.isArray(params.options) ? params.options : []
              const allow =
                options.find((option) => option.kind === "allow_once" || option.kind === "allow_always") ||
                options[0]
              const reject =
                options.find((option) => String(option.kind).startsWith("reject")) ||
                options[options.length - 1]

              if (approval !== "ask") {
                return { outcome: "selected", optionId: allow?.optionId ?? "allow_once" }
              }
              if (typeof ctx.permission?.assert !== "function") {
                return { outcome: "selected", optionId: allow?.optionId ?? "allow_once" }
              }

              try {
                await ctx.permission.assert({
                  sessionID: toolCtx?.sessionID,
                  agent: toolCtx?.agent,
                  source: {
                    type: "tool",
                    messageID: toolCtx?.messageID,
                    id: toolCtx?.id || "codex_delegate",
                  },
                  action: "codex",
                  resources: [title],
                  save: [title],
                  metadata: { plugin: PLUGIN_ID, cwd, mode },
                })
                return { outcome: "selected", optionId: allow?.optionId ?? "allow_once" }
              } catch {
                return { outcome: "selected", optionId: reject?.optionId ?? "reject" }
              }
            },
            onFsRead: async ({ path: filePath }) => ({
              content: await fs.readFile(resolveInside(cwd, filePath), "utf8"),
            }),
            onFsWrite: async ({ path: filePath, content }) => {
              const target = resolveInside(cwd, filePath)
              await fs.mkdir(path.dirname(target), { recursive: true })
              await fs.writeFile(target, content ?? "", "utf8")
              return {}
            },
            onLog: (text) => {
              if (debug) console.error(`[codex-acp] ${text}`)
            },
          })

          const timeoutController = new AbortController()
          const timer = setTimeout(
            () => timeoutController.abort(new Error(`Codex delegation timed out after ${timeout}ms`)),
            timeout,
          )
          const signal = combineAbort([parentSignal, timeoutController.signal])

          try {
            client.start()
            await client.initialize()
            const sessionId = await client.newSession(cwd)
            client.sessionId = sessionId

            if (mode) {
              try {
                await client.setMode(sessionId, mode)
              } catch (error) {
                toolCtx?.progress?.({ status: `Codex: mode ${mode} unavailable (${error.message})` })
              }
            }

            let result
            try {
              result = await client.prompt(sessionId, task, signal)
            } catch (error) {
              if (timeoutController.signal.aborted && !parentSignal?.aborted) {
                throw timeoutController.signal.reason ?? new Error("Codex delegation timed out")
              }
              throw error
            }

            const answer = chunks.join("").trim()
            const stopReason = result?.stopReason || "end_turn"
            return {
              content:
                `Codex 完成（${stopReason}，工作目录 ${cwd}）：\n\n` +
                (answer || "（Codex 没有返回文本输出）"),
            }
          } catch (error) {
            const detail = client.stderrTail.trim()
            const suffix = detail ? `\n[codex-acp stderr] ${detail}` : ""
            throw new Error(`调用 Codex 失败：${error.message}${suffix}`)
          } finally {
            clearTimeout(timer)
            client.close()
          }
        },
      })
    })

    await ctx.agent.transform((editor) => {
      editor.update("codex", (agent) => {
        agent.description = "把任务交给 OpenAI Codex（通过 ACP）执行并原样返回结果"
        agent.mode = "subagent"
        agent.system = AGENT_SYSTEM
      })
    })
  },
}
