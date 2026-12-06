import { For, createSignal, onCleanup, onMount } from "solid-js"
import { Command, MenuItem, Panel, Plugin, type MenuItem as MenuItemView, type PanelTab, usePlugin } from "@opencode/plugin/gui"
import { Rpc } from "@opencode/plugin/rpc"
import { defineCodexRpc } from "../rpc.js"

const CodexRpc = defineCodexRpc(Rpc)

interface Task {
  id: string
  status: string
  elapsed: string
  cwd: string
  protocolVersion: string
  agentState: string
  stopReason: string
  error: string
  answer: string
  progress: string[]
  background: string[]
  subagents: { id: string; title: string; state: string }[]
}

const label: Record<string, string> = {
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
}

function CodexPanel() {
  const ctx = usePlugin()
  const [tasks, setTasks] = createSignal<Task[]>([])
  const [error, setError] = createSignal("")
  const [refreshing, setRefreshing] = createSignal(false)

  async function refresh() {
    if (refreshing()) return
    setRefreshing(true)
    try {
      const result: any = await ctx.client.rpc(CodexRpc).list({})
      const list = result?.tasks ?? result?.output?.tasks ?? result?.data?.tasks ?? []
      setTasks(list)
      setError("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRefreshing(false)
    }
  }

  onMount(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 3000)
    onCleanup(() => clearInterval(timer))
  })

  return (
    <div style={{ padding: "12px", height: "100%", "overflow-y": "auto", "font-size": "13px" }}>
      <div style={{ display: "flex", "align-items": "center", gap: "8px", "margin-bottom": "12px" }}>
        <strong>{ctx.t("panel.title")}</strong>
        <button disabled={refreshing()} onClick={() => void refresh()}>
          {refreshing() ? ctx.t("panel.refreshing") : ctx.t("panel.refresh")}
        </button>
      </div>

      {error() && <div style={{ color: "var(--danger, #e06c75)", "margin-bottom": "8px" }}>{error()}</div>}

      {tasks().length === 0 && !error() && <div>{ctx.t("panel.empty")}</div>}

      <For each={tasks()}>
        {(task) => (
          <div
            style={{
              border: "1px solid var(--border, #333)",
              "border-radius": "6px",
              padding: "8px",
              "margin-bottom": "10px",
            }}
          >
            <div style={{ "font-weight": "600" }}>
              {task.id} · {label[task.status] ?? task.status} · {task.elapsed} · ACP v{task.protocolVersion}
            </div>
            <div style={{ opacity: 0.75, "word-break": "break-all" }}>{task.cwd}</div>
            {task.agentState && <div>{ctx.t("panel.codex")}: {task.agentState}{task.stopReason ? ` (${task.stopReason})` : ""}</div>}
            {task.progress.length > 0 && <div>{ctx.t("panel.progress")}: {task.progress[task.progress.length - 1]}</div>}
            {task.background.length > 0 && <div>{ctx.t("panel.background")}: {task.background.join(", ")}</div>}
            {task.subagents.length > 0 && (
              <div>
                {ctx.t("panel.subagents")}: {task.subagents.map((item) => `${item.id}${item.title ? ` ${item.title}` : ""}${item.state ? ` (${item.state})` : ""}`).join("; ")}
              </div>
            )}
            {task.error && <div style={{ color: "var(--danger, #e06c75)" }}>{ctx.t("panel.error")}: {task.error}</div>}
            {task.answer && <pre style={{ "white-space": "pre-wrap", "margin-top": "8px" }}>{task.answer}</pre>}
          </div>
        )}
      </For>
    </div>
  )
}

export default Plugin.define({
  i18n: {
    en: {
      "command.open": "Open Codex tasks",
      "menu.open": "Codex tasks",
      "panel.title": "Codex Tasks",
      "panel.refresh": "Refresh",
      "panel.refreshing": "Refreshing",
      "panel.empty": "No Codex tasks yet. Delegate work from the conversation.",
      "panel.codex": "Codex",
      "panel.progress": "Progress",
      "panel.background": "Background",
      "panel.subagents": "Subagents",
      "panel.error": "Error",
    },
    zh: {
      "command.open": "打开 Codex 任务面板",
      "menu.open": "Codex 任务",
      "panel.title": "Codex 任务",
      "panel.refresh": "刷新",
      "panel.refreshing": "刷新中",
      "panel.empty": "暂无 Codex 任务，可在对话中委托任务后查看。",
      "panel.codex": "Codex 状态",
      "panel.progress": "最近进度",
      "panel.background": "后台工作",
      "panel.subagents": "子代理",
      "panel.error": "错误",
    },
  },
  setup(ctx) {
    const tab: PanelTab = {
      id: "codex",
      get title() {
        return ctx.t("panel.title")
      },
      closable: "compact",
      fallback: true,
    }

    ctx.add(Panel, {
      id: "codex",
      region: "side",
      width: 420,
      mobile: {
        get title() {
          return ctx.t("panel.title")
        },
        order: 45,
        kind: "menu",
        icon: "terminal",
      },
      list: (input) => (input.open.includes("codex") ? [tab] : []),
      render: () => <CodexPanel />,
    })

    const openPanel = () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(`${ctx.id}:codex`, session)
    }

    ctx.add(Command, () => ({
      id: "open",
      title: ctx.t("command.open"),
      keywords: "codex acp tasks status",
      slash: { name: "codex-status" },
      run: openPanel,
    }))

    // A launcher in the side region's "+" menu and in New tab view. Without
    // this, Panel.list only sees tabs already stored on the session.
    ctx.add(MenuItem, (): MenuItemView => {
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "open",
        title: ctx.t("menu.open"),
        icon: "terminal",
        keybind: `${ctx.id}.open`,
        opened: !!session && ctx.layout.state(`${ctx.id}:codex`, session) !== "closed",
        run: openPanel,
      }
    })
  },
})
