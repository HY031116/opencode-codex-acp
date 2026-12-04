/**
 * TUI part: a status panel for Codex tasks.
 *
 * No JSX / Solid dependency: it uses OpenCode's built-in dialog and the RPC
 * contract exposed by the server part.
 */
import { Plugin } from "@opencode/plugin/tui"

function renderTasks(tasks) {
  if (!tasks.length) return "当前没有 Codex 任务。\n\n用 codex_delegate 提交任务后，这里会显示状态。"
  const lines = []
  for (const task of tasks) {
    lines.push(
      `[${task.id}] ${statusLabel(task.status)}  ${task.elapsed}  ACP v${task.protocolVersion || "?"}`,
    )
    lines.push(`  目录: ${task.cwd}`)
    if (task.agentState) {
      lines.push(`  Codex: ${task.agentState}${task.stopReason ? ` (${task.stopReason})` : ""}`)
    }
    if (task.progress.length) lines.push(`  最近进度: ${task.progress.at(-1)}`)
    if (task.background.length) lines.push(`  后台工作: ${task.background.join(", ")}`)
    if (task.subagents.length) {
      lines.push(
        `  子代理: ${task.subagents
          .map((s) => `${s.id}${s.title ? ` ${s.title}` : ""}${s.state ? ` (${s.state})` : ""}`)
          .join("; ")}`,
      )
    }
    if (task.error) lines.push(`  错误: ${task.error}`)
    if (task.answer) {
      lines.push(`  结果:\n${task.answer}`)
    }
    lines.push("")
  }
  return lines.join("\n").trim()
}

function statusLabel(status) {
  return { running: "运行中", completed: "已完成", failed: "失败", cancelled: "已取消" }[status] ?? status
}

export default Plugin.define({
  id: "codex-acp.tui",
  async setup(context) {
    let CodexRpc
    try {
      const [{ Rpc }, { defineCodexRpc }] = await Promise.all([
        import("@opencode/plugin/rpc"),
        import("./rpc.js"),
      ])
      CodexRpc = defineCodexRpc(Rpc)
    } catch (error) {
      console.error(`[codex-acp.tui] RPC contract unavailable: ${error.message}`)
      return
    }

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "codex-acp.status",
          title: "Codex 任务状态面板",
          group: "Codex",
          palette: true,
          slash: { name: "codex-status", aliases: ["codex-tasks", "codex-panel"] },
          run: async () => {
            try {
              const result = await context.client.rpc(CodexRpc).list({})
              const tasks = Array.isArray(result?.tasks)
                ? result.tasks
                : Array.isArray(result?.output?.tasks)
                  ? result.output.tasks
                  : (result?.data?.tasks ?? [])
              await context.ui.dialog.alert({
                title: "Codex 任务状态",
                message: renderTasks(tasks),
              })
            } catch (error) {
              await context.ui.dialog.alert({
                title: "Codex 任务状态",
                message: `读取状态失败：${error.message}`,
              })
            }
          },
        },
      ],
    }))
  },
})
