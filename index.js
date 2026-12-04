/**
 * OpenCode V2 plugin: delegate work to OpenAI Codex through ACP v2.
 *
 * OpenCode normally exposes itself as an ACP agent (`opencode acp`). This
 * plugin reverses the direction: it is an ACP *client* that spawns `codex-acp`,
 * submits tasks in the background, and injects the result back into the
 * originating OpenCode session when the agent reports `idle`.
 *
 * Uses ACP v2 semantics (preferred, with v1 fallback):
 *   - session/prompt returns on message insertion, not completion
 *   - completion is a `state_update` with `state: "idle"` + stopReason
 *   - `state_update.background` lists detached work
 *   - Codex subagents arrive as `subagent_update` child sessions
 *
 * Tools:
 *   codex_delegate  submit a task, returns immediately with a task ID
 *   codex_status    query state, background work, and child sessions
 *   codex_send      follow up on an existing Codex session
 *   codex_cancel    cancel a running task
 * Agent:
 *   codex           dispatcher that relays the task and the final answer
 *
 * Configuration (env vars; `ctx.options` wins when loaded from opencode.json):
 *   CODEX_ACP_COMMAND       adapter command, default "codex-acp"
 *   CODEX_ACP_ARGS          space separated extra arguments
 *   CODEX_ACP_APPROVAL      "ask" (default) or "auto"
 *   CODEX_ACP_TIMEOUT_MS    per-task timeout, default 600000
 *   CODEX_ACP_DEBUG         "1" forwards adapter stderr to the OpenCode log
 */
import fs from "node:fs/promises"
import path from "node:path"
import { AcpClient } from "./acp-client.js"

const PLUGIN_ID = "opencode-codex-acp"
const MAX_LIVE_SESSIONS = 8
const IDLE_TTL_MS = 30 * 60 * 1000
const MAX_PROGRESS = 8

const DELEGATE_DESCRIPTION =
  "Submit a task to OpenAI Codex in the current workspace over ACP v2. " +
  "Returns immediately with a task ID; Codex keeps running in the background. " +
  "When it finishes, a '[Codex 后台任务 ...]' message is injected into this session. " +
  "Use codex_status to check state (including background work and Codex subagents), " +
  "codex_send to follow up, codex_cancel to stop."

const STATUS_DESCRIPTION =
  "Check the state of background Codex tasks: running/completed/failed/cancelled, " +
  "elapsed time, ACP version, recent progress, background work, subagents, and the result. " +
  "Omit taskId to list tasks in this session."

const SEND_DESCRIPTION =
  "Send a follow-up message to an existing completed Codex task. Returns immediately; " +
  "the answer is injected into the session when done."

const CANCEL_DESCRIPTION = "Cancel a running background Codex task by task ID."

const AGENT_SYSTEM = `You are the Codex bridge subagent.
1. Forward the user's task to the ${"`codex_delegate`"} tool unchanged and in full.
2. The tool returns immediately with a task ID. Tell the user the task is running in the background.
3. A message like "[Codex 后台任务 ...]" will arrive when Codex finishes. Relay its content verbatim to the user.
4. If the user asks about progress or Codex's own subagents, use ${"`codex_status`"}.
5. To continue the same Codex session, use ${"`codex_send`"}; to stop it, use ${"`codex_cancel`"}.
Rules:
- Do not solve the task yourself; do not replace Codex with your own implementation.
- Keep file paths, commands, errors, and code from Codex's output intact.
- If delegation fails, report the exact error instead of guessing a result.`

const tasks = new Map()
let taskCounter = 0

function nextTaskId() {
  taskCounter += 1
  return `cdx_${Date.now().toString(36)}_${taskCounter.toString(36)}`
}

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

function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`
}

function statusLabel(status) {
  return {
    running: "运行中",
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消",
  }[status] ?? status
}

function formatTask(task, verbose) {
  const elapsed = formatDuration((task.finishedAt ?? Date.now()) - task.startedAt)
  const lines = [
    `[${task.id}] ${statusLabel(task.status)} | ${elapsed} | ACP v${task.protocolVersion ?? "?"} | ${task.cwd}`,
  ]
  if (task.agentState) lines.push(`  Codex 状态: ${task.agentState}${task.stopReason ? ` (${task.stopReason})` : ""}`)
  if (task.progress.length) lines.push(`  最近进度: ${task.progress[task.progress.length - 1]}`)
  if (task.background.length) {
    lines.push(`  后台工作: ${task.background.map((item) => item.type).join(", ")}`)
  }
  if (task.subagents.size) {
    lines.push(
      `  子代理: ${[...task.subagents.entries()]
        .map(([id, info]) => `${id}${info.title ? ` ${info.title}` : ""}${info.state ? ` (${info.state})` : ""}`)
        .join("; ")}`,
    )
  }
  if (task.error) lines.push(`  错误: ${task.error}`)

  const answer = task.chunks.join("").trim()
  if (verbose) {
    lines.push(`  结果:\n${answer || "（无文本输出）"}`)
  } else if (answer) {
    lines.push(`  结果预览: ${answer.slice(0, 300).replace(/\s+/g, " ")}${answer.length > 300 ? "..." : ""}`)
  }
  return lines.join("\n")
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

    function closeTaskSession(task) {
      if (task.idleTimer) {
        clearTimeout(task.idleTimer)
        task.idleTimer = null
      }
      if (task.timeoutTimer) {
        clearTimeout(task.timeoutTimer)
        task.timeoutTimer = null
      }
      if (task.client) {
        if (task.acpSessionId) {
          // ACP v2 closes a session explicitly so Codex stops background work.
          void Promise.race([
            task.client.closeSession(task.acpSessionId),
            new Promise((resolve) => setTimeout(resolve, 1000)),
          ]).catch(() => {})
        }
        try {
          task.client.close()
        } catch {
          // already gone
        }
        task.client = null
      }
    }

    function pruneSessions() {
      const live = [...tasks.values()].filter((task) => task.client)
      if (live.length <= MAX_LIVE_SESSIONS) return
      live
        .sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt))
        .slice(0, live.length - MAX_LIVE_SESSIONS)
        .forEach(closeTaskSession)
    }

    function scheduleIdleClose(task) {
      if (task.idleTimer) clearTimeout(task.idleTimer)
      task.idleTimer = setTimeout(() => {
        if (task.status !== "running" && task.client) closeTaskSession(task)
      }, IDLE_TTL_MS)
      task.idleTimer.unref?.()
    }

    async function notifyCompletion(task) {
      const elapsed = formatDuration((task.finishedAt ?? Date.now()) - task.startedAt)
      const answer = task.chunks.join("").trim() || "（Codex 没有返回文本输出）"
      const text =
        `[Codex 后台任务 ${task.id} ${statusLabel(task.status)}]\n` +
        `耗时: ${elapsed} | stopReason: ${task.stopReason ?? "-"}\n` +
        (task.error ? `错误: ${task.error}\n` : "") +
        `\n${answer}\n\n（任务 ID: ${task.id}）`

      try {
        if (typeof ctx.session?.synthetic === "function") {
          await ctx.session.synthetic({ sessionID: task.sessionID, text })
        } else {
          console.error(`[${PLUGIN_ID}] completion for ${task.id}:\n${text}`)
        }
      } catch (error) {
        console.error(
          `[${PLUGIN_ID}] failed to inject completion for ${task.id}: ${error.message}`,
        )
      }
    }

    function finish(task, status, error) {
      task.status = status
      task.finishedAt = Date.now()
      if (error) task.error = error
      if (task.timeoutTimer) clearTimeout(task.timeoutTimer)
      task.timeoutTimer = null
      task.abortController = null
      task.promptPromise = null
      task.completionPending = false
      scheduleIdleClose(task)
    }

    function handleState(task, update, sessionId) {
      if (!update || update.sessionUpdate !== "state_update") return
      if (sessionId && sessionId !== task.acpSessionId) return
      if (Array.isArray(update.background)) task.background = update.background

      const state = update.state
      if (state === "running" || state === "requires_action" || state === "unknown") {
        task.sawRunning = true
        task.agentState = state
        return
      }
      if (state !== "idle") return
      task.agentState = "idle"
      if (!task.completionPending || task.finishedAt) return
      if (!task.sawRunning && !task.promptAccepted) return

      const reason = update.stopReason ?? "end_turn"
      if (reason === "error") {
        finish(task, "failed", "Codex 报告执行错误")
      } else if (reason === "cancelled") {
        finish(task, "cancelled")
      } else {
        task.stopReason = reason
        finish(task, "completed")
      }
      void notifyCompletion(task)
    }

    function handleSubagent(task, update, sessionId) {
      if (!update || update.sessionUpdate !== "subagent_update") return
      if (sessionId && sessionId !== task.acpSessionId) return
      const childId = update.sessionId
      if (!childId) return
      const previous = task.subagents.get(childId) ?? {}
      const rawState = update.state ?? previous.state
      const state = typeof rawState === "object" && rawState !== null
        ? `${rawState.state ?? "unknown"}${rawState.stopReason ? ` (${rawState.stopReason})` : ""}`
        : rawState
      task.subagents.set(childId, {
        title: update.title ?? previous.title,
        description: update.description ?? previous.description,
        state,
        cwd: update.cwd ?? previous.cwd,
      })
      if (update.title) task.progress.push(`子代理 ${childId}: ${update.title}`)
    }

    function makeClient(task) {
      return new AcpClient({
        command,
        args,
        cwd: task.cwd,
        env,
        onUpdate: (update, sessionId) => {
          if (!update || (sessionId && sessionId !== task.acpSessionId)) return
          if (update.sessionUpdate === "agent_message_chunk") {
            if (update.content?.type === "text" && update.content.text) {
              task.chunks.push(update.content.text)
            }
            return
          }
          if (
            update.sessionUpdate === "tool_call" ||
            update.sessionUpdate === "tool_call_update"
          ) {
            const title = update.title || update.toolCallId
            if (title && task.progress[task.progress.length - 1] !== title) {
              task.progress.push(title)
              if (task.progress.length > MAX_PROGRESS) task.progress.shift()
              if (task.liveProgress) {
                try {
                  task.liveProgress({ status: `Codex ${task.id}: ${title}` })
                } catch {
                  // progress may no longer be active after the tool returned
                }
              }
            }
          }
        },
        onState: (update, sessionId) => handleState(task, update, sessionId),
        onSubagent: (update, sessionId) => handleSubagent(task, update, sessionId),
        onPermission: async (params) => {
          const subject = params.subject ?? {}
          const toolCall = params.toolCall ?? (subject.type === "tool_call" ? subject.toolCall : {}) ?? {}
          const title = params.title || toolCall.title || "Codex 工具调用"
          const choices = Array.isArray(params.options) ? params.options : []
          const allow =
            choices.find((option) => option.kind === "allow_once" || option.kind === "allow_always") ||
            choices[0]
          const reject =
            choices.find((option) => String(option.kind).startsWith("reject")) ||
            choices[choices.length - 1]

          if (approval !== "ask" || typeof ctx.permission?.assert !== "function") {
            return { outcome: "selected", optionId: allow?.optionId ?? "allow_once" }
          }
          try {
            await ctx.permission.assert({
              sessionID: task.permission.sessionID,
              agent: task.permission.agent,
              source: {
                type: "tool",
                messageID: task.permission.messageID,
                id: task.permission.id,
              },
              action: "codex",
              resources: [title],
              save: [title],
              metadata: {
                plugin: PLUGIN_ID,
                taskId: task.id,
                cwd: task.cwd,
                mode: task.mode,
                protocolVersion: task.protocolVersion,
              },
            })
            return { outcome: "selected", optionId: allow?.optionId ?? "allow_once" }
          } catch {
            return { outcome: "selected", optionId: reject?.optionId ?? "reject" }
          }
        },
        onFsRead: async ({ path: filePath }) => ({
          content: await fs.readFile(resolveInside(task.cwd, filePath), "utf8"),
        }),
        onFsWrite: async ({ path: filePath, content }) => {
          const target = resolveInside(task.cwd, filePath)
          await fs.mkdir(path.dirname(target), { recursive: true })
          await fs.writeFile(target, content ?? "", "utf8")
          return {}
        },
        onLog: (text) => {
          if (debug) console.error(`[codex-acp] ${text}`)
        },
      })
    }

    async function ensureClient(task) {
      if (task.client) return
      const client = makeClient(task)
      client.start()
      try {
        await client.initialize()
        task.protocolVersion = client.protocolVersion
        const sessionId = await client.newSession(task.cwd)
        if (task.mode) {
          try {
            await client.setMode(sessionId, task.mode)
          } catch (error) {
            task.progress.push(`模式 ${task.mode} 不可用: ${error.message}`)
          }
        }
        task.client = client
        task.acpSessionId = sessionId
        pruneSessions()
      } catch (error) {
        client.close()
        throw error
      }
    }

    function startPrompt(task, text) {
      task.status = "running"
      task.chunks = []
      task.progress = []
      task.finishedAt = null
      task.error = null
      task.stopReason = null
      task.cancelRequested = false
      task.completionPending = true
      task.sawRunning = false
      task.promptAccepted = false
      task.background = []
      task.subagents.clear()

      if (task.idleTimer) {
        clearTimeout(task.idleTimer)
        task.idleTimer = null
      }
      const controller = new AbortController()
      task.abortController = controller
      task.timeoutTimer = setTimeout(() => {
        const message = `任务 ${task.id} 超时 (${task.timeoutMs}ms)`
        task.cancelRequested = true
        if (task.acpSessionId) void task.client?.cancelSession(task.acpSessionId)
        if (!task.finishedAt) {
          finish(task, "failed", message)
          void notifyCompletion(task)
        }
        controller.abort(new Error(message))
      }, task.timeoutMs)

      let promptPromise
      try {
        promptPromise = task.client.prompt(task.acpSessionId, text, controller.signal)
      } catch (error) {
        finish(task, "failed", error.message)
        void notifyCompletion(task)
        return
      }
      task.promptPromise = promptPromise

      promptPromise
        .then((result) => {
          task.promptAccepted = true
          // v1 has no state_update: the prompt response ends the turn.
          if (task.client && !task.client.isV2 && !task.finishedAt) {
            task.stopReason = result?.stopReason ?? "end_turn"
            finish(task, "completed")
            void notifyCompletion(task)
          }
        })
        .catch((error) => {
          if (task.finishedAt) return
          const cancelled = task.cancelRequested || controller.signal.aborted
          finish(task, cancelled ? "cancelled" : "failed", error.message)
          void notifyCompletion(task)
        })
    }

    function createTask(input, toolCtx) {
      const sessionID = toolCtx?.sessionID
      const task = {
        id: nextTaskId(),
        sessionID,
        cwd: input.cwd ? path.resolve(String(input.cwd)) : path.resolve(ctx.location?.directory || process.cwd()),
        mode: typeof input.mode === "string" && input.mode ? input.mode : undefined,
        timeoutMs: Math.max(1000, Math.min(asNumber(input.timeoutMs, defaultTimeout), 3600000)),
        permission: {
          sessionID,
          agent: toolCtx?.agent,
          messageID: toolCtx?.messageID,
          id: toolCtx?.id || "codex_delegate",
        },
        liveProgress: toolCtx?.progress,
        status: "running",
        startedAt: Date.now(),
        finishedAt: null,
        progress: [],
        chunks: [],
        stopReason: null,
        error: null,
        client: null,
        acpSessionId: null,
        protocolVersion: null,
        agentState: null,
        background: [],
        subagents: new Map(),
        completionPending: false,
        sawRunning: false,
        promptAccepted: false,
        cancelRequested: false,
        abortController: null,
        timeoutTimer: null,
        idleTimer: null,
        promptPromise: null,
      }
      tasks.set(task.id, task)
      return task
    }

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "codex_delegate",
        description: DELEGATE_DESCRIPTION,
        input: {
          type: "object",
          properties: {
            task: { type: "string", description: "The full task or question to hand to Codex." },
            cwd: {
              type: "string",
              description: "Optional absolute workspace directory. Defaults to the current OpenCode location.",
            },
            mode: {
              type: "string",
              enum: ["read-only", "workspace-write", "agent", "agent-full-access"],
              description: "Optional Codex sandbox/approval mode.",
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
          const taskText = typeof input.task === "string" ? input.task.trim() : ""
          if (!taskText) throw new Error("task must not be empty")

          const task = createTask(input, toolCtx)
          void (async () => {
            try {
              await ensureClient(task)
              startPrompt(task, taskText)
            } catch (error) {
              finish(task, "failed", error.message)
              await notifyCompletion(task)
            }
          })()

          return {
            content:
              `Codex 任务 ${task.id} 已提交，正在后台运行。\n` +
              `工作目录: ${task.cwd}\n` +
              `完成后会把结果注入本会话；期间可用 codex_status 查询状态。`,
          }
        },
      })

      editor.add({
        name: "codex_status",
        description: STATUS_DESCRIPTION,
        input: {
          type: "object",
          properties: {
            taskId: { type: "string", description: "Task ID to inspect. Omit to list tasks." },
            all: { type: "boolean", description: "List tasks from all sessions, not just this one." },
          },
          additionalProperties: false,
        },
        execute: async (input, toolCtx) => {
          if (input.taskId) {
            const task = tasks.get(input.taskId)
            return { content: task ? formatTask(task, true) : `找不到 Codex 任务 ${input.taskId}` }
          }
          const list = [...tasks.values()]
            .filter((task) => input.all || task.sessionID === toolCtx?.sessionID)
            .sort((a, b) => b.startedAt - a.startedAt)
          return {
            content: list.length
              ? list.map((task) => formatTask(task, false)).join("\n\n")
              : "当前没有 Codex 任务。",
          }
        },
      })

      editor.add({
        name: "codex_send",
        description: SEND_DESCRIPTION,
        input: {
          type: "object",
          properties: {
            taskId: { type: "string", description: "ID of an existing Codex task." },
            message: { type: "string", description: "Follow-up message for that Codex session." },
          },
          required: ["taskId", "message"],
          additionalProperties: false,
        },
        execute: async (input) => {
          const task = tasks.get(input.taskId)
          if (!task) throw new Error(`找不到 Codex 任务 ${input.taskId}`)
          if (task.status === "running") throw new Error(`任务 ${task.id} 仍在运行`)
          if (!task.client) throw new Error(`任务 ${task.id} 的会话已过期，请用 codex_delegate 新建任务`)
          const message = typeof input.message === "string" ? input.message.trim() : ""
          if (!message) throw new Error("message must not be empty")

          startPrompt(task, message)
          return { content: `已向 ${task.id} 追加追问，正在后台运行。` }
        },
      })

      editor.add({
        name: "codex_cancel",
        description: CANCEL_DESCRIPTION,
        input: {
          type: "object",
          properties: {
            taskId: { type: "string", description: "ID of the running Codex task to cancel." },
          },
          required: ["taskId"],
          additionalProperties: false,
        },
        execute: async (input) => {
          const task = tasks.get(input.taskId)
          if (!task) throw new Error(`找不到 Codex 任务 ${input.taskId}`)
          if (task.status !== "running") {
            return { content: `任务 ${task.id} 当前状态是 ${statusLabel(task.status)}，无需取消。` }
          }
          task.cancelRequested = true
          task.completionPending = false
          if (task.acpSessionId) void task.client?.cancelSession(task.acpSessionId)
          closeTaskSession(task)
          finish(task, "cancelled")
          await notifyCompletion(task)
          return { content: `已请求取消任务 ${task.id}。` }
        },
      })
    })

    await ctx.agent.transform((editor) => {
      editor.update("codex", (agent) => {
        agent.description = "把任务交给 OpenAI Codex（ACP v2 后台协作）并原样返回结果"
        agent.mode = "subagent"
        agent.system = AGENT_SYSTEM
      })
    })

    function taskSummaries() {
      return [...tasks.values()]
        .sort((a, b) => b.startedAt - a.startedAt)
        .map((task) => ({
          id: task.id,
          status: task.status,
          elapsed: formatDuration((task.finishedAt ?? Date.now()) - task.startedAt),
          sessionID: task.sessionID ?? "",
          cwd: task.cwd,
          protocolVersion: String(task.protocolVersion ?? ""),
          agentState: task.agentState ?? "",
          stopReason: task.stopReason ?? "",
          error: task.error ?? "",
          answer: task.chunks.join("").trim(),
          progress: [...task.progress],
          background: task.background.map((item) => item.type ?? String(item)),
          subagents: [...task.subagents.entries()].map(([id, info]) => ({
            id,
            title: info.title ?? "",
            state: info.state ?? "",
          })),
        }))
    }

    let rpcRegistration
    try {
      const [{ Rpc }, { defineCodexRpc }] = await Promise.all([
        import("@opencode/plugin/rpc"),
        import("./rpc.js"),
      ])
      const CodexRpc = defineCodexRpc(Rpc)
      rpcRegistration = await ctx.rpc.register(CodexRpc, {
        list: async () => ({ tasks: taskSummaries() }),
      })
    } catch (error) {
      console.error(`[${PLUGIN_ID}] RPC registration unavailable: ${error.message}`)
    }

    return () => {
      if (rpcRegistration) void rpcRegistration.dispose()
      for (const task of tasks.values()) closeTaskSession(task)
      tasks.clear()
    }
  },
}
