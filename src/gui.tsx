import { For, createSignal, onCleanup, onMount } from "solid-js"
import {
  Command,
  ComposerPill,
  MenuItem,
  Panel,
  Plugin,
  type MenuItem as MenuItemView,
  type PanelTab,
  usePlugin,
} from "@opencode/plugin/gui"
import { Rpc } from "@opencode/plugin/rpc"
import { defineCodexRpc } from "../rpc.js"

const CodexRpc = defineCodexRpc(Rpc)

interface Task {
  id: string
  status: string
  elapsed: string
  sessionID: string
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

const statusLabel: Record<string, string> = {
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
}

interface PanelProps {
  tasks: () => Task[]
  error: () => string
  refreshing: () => boolean
  refresh: () => void
}

function CodexPanel(props: PanelProps) {
  const ctx = usePlugin()

  return (
    <div style={{ padding: "12px", height: "100%", "overflow-y": "auto", "font-size": "13px" }}>
      <div style={{ display: "flex", "align-items": "center", gap: "8px", "margin-bottom": "12px" }}>
        <strong>{ctx.t("panel.title")}</strong>
        <button disabled={props.refreshing()} onClick={props.refresh}>
          {props.refreshing() ? ctx.t("panel.refreshing") : ctx.t("panel.refresh")}
        </button>
      </div>

      {props.error() && (
        <div style={{ color: "var(--danger, #e06c75)", "margin-bottom": "8px" }}>{props.error()}</div>
      )}

      {props.tasks().length === 0 && !props.error() && <div>{ctx.t("panel.empty")}</div>}

      <For each={props.tasks()}>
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
              {task.id} · {statusLabel[task.status] ?? task.status} · {task.elapsed} · ACP v
              {task.protocolVersion}
            </div>
            <div style={{ opacity: 0.75, "word-break": "break-all" }}>{task.cwd}</div>
            {task.agentState && (
              <div>
                {ctx.t("panel.codex")}: {task.agentState}
                {task.stopReason ? ` (${task.stopReason})` : ""}
              </div>
            )}
            {task.progress.length > 0 && (
              <div>
                {ctx.t("panel.progress")}: {task.progress[task.progress.length - 1]}
              </div>
            )}
            {task.background.length > 0 && (
              <div>
                {ctx.t("panel.background")}: {task.background.join(", ")}
              </div>
            )}
            {task.subagents.length > 0 && (
              <div>
                {ctx.t("panel.subagents")}:{" "}
                {task.subagents
                  .map(
                    (item) =>
                      `${item.id}${item.title ? ` ${item.title}` : ""}${item.state ? ` (${item.state})` : ""}`,
                  )
                  .join("; ")}
              </div>
            )}
            {task.error && (
              <div style={{ color: "var(--danger, #e06c75)" }}>
                {ctx.t("panel.error")}: {task.error}
              </div>
            )}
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
      "pill.running": "Codex tasks running",
      "pill.idle": "Codex tasks",
      "pill.detail": "Task status",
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
      "pill.running": "Codex 任务运行中",
      "pill.idle": "Codex 任务",
      "pill.detail": "任务状态",
    },
  },
  setup(ctx) {
    const [tasks, setTasks] = createSignal<Task[]>([])
    const [error, setError] = createSignal("")
    const [refreshing, setRefreshing] = createSignal(false)
    let disposed = false

    async function refresh() {
      if (refreshing()) return
      setRefreshing(true)
      try {
        for (let attempt = 0; !disposed; attempt++) {
          const directory = ctx.sessions.current()?.location?.directory
          if (!directory) return

          try {
            const result: any = await ctx.client.rpc(CodexRpc).list({}, { location: { directory } })
            if (disposed) return
            const list = result?.tasks ?? result?.output?.tasks ?? result?.data?.tasks ?? []
            setTasks(list)
            setError("")
            return
          } catch (cause) {
            if (disposed) return
            const failure = typeof cause === "object" && cause !== null ? cause : undefined
            const type = failure && "type" in failure && typeof failure.type === "string" ? failure.type : ""
            if (type === "rpc.unavailable" && attempt < 3) {
              await new Promise<void>((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
              continue
            }

            const message =
              failure && "message" in failure && typeof failure.message === "string" ? failure.message : String(cause)
            setError(type ? `${type}: ${message}` : message)
            return
          }
        }
      } finally {
        setRefreshing(false)
      }
    }

    void refresh()
    const timer = setInterval(() => void refresh(), 2000)

    const openPanel = () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(`${ctx.id}:codex`, session)
    }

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
      render: () => <CodexPanel tasks={tasks} error={error} refreshing={refreshing} refresh={refresh} />,
    })

    ctx.add(Command, () => ({
      id: "open",
      title: ctx.t("command.open"),
      keywords: "codex acp tasks status",
      slash: { name: "codex-status" },
      run: openPanel,
    }))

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

    // Status pill in the composer row, next to the app's background work.
    ctx.add(ComposerPill, {
      id: "codex",
      order: 20,
      show: (input) => {
        const list = tasks().filter((task) => task.sessionID === input.session.id)
        if (list.length === 0) return undefined

        const running = list.filter((task) => task.status === "running").length
        const failed = list.filter((task) => task.status === "failed").length
        return {
          icon: "terminal",
          label: running > 0 ? `${running} ${ctx.t("pill.running")}` : `${list.length} ${ctx.t("pill.idle")}`,
          title: ctx.t("pill.detail"),
          tone: failed > 0 ? "danger" : running > 0 ? "warning" : "success",
          rows: list.map((task) => ({
            id: task.id,
            label: `${task.id} · ${statusLabel[task.status] ?? task.status} · ${task.elapsed}`,
            detail: task.agentState || task.stopReason || task.cwd,
            tone:
              task.status === "failed" ? "danger" : task.status === "running" ? "warning" : "success",
            run: openPanel,
          })),
        }
      },
    })

    return () => {
      disposed = true
      clearInterval(timer)
    }
  },
})
