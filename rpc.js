/**
 * Shared RPC contract between the server plugin and the TUI plugin.
 *
 * Kept as a factory so both sides can create the contract via Rpc.define
 * without importing @opencode/plugin/rpc at module load time. If the RPC API
 * is unavailable, the server skips registration and the TUI skips loading.
 */
export function defineCodexRpc(Rpc) {
  const taskSchema = {
    type: "object",
    properties: {
      id: { type: "string" },
      status: { type: "string" },
      elapsed: { type: "string" },
      sessionID: { type: "string" },
      cwd: { type: "string" },
      protocolVersion: { type: "string" },
      agentState: { type: "string" },
      stopReason: { type: "string" },
      error: { type: "string" },
      answer: { type: "string" },
      progress: { type: "array", items: { type: "string" } },
      background: { type: "array", items: { type: "string" } },
      subagents: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            state: { type: "string" },
          },
          required: ["id", "title", "state"],
          additionalProperties: false,
        },
      },
    },
    required: [
      "id",
      "status",
      "elapsed",
      "sessionID",
      "cwd",
      "protocolVersion",
      "agentState",
      "stopReason",
      "error",
      "answer",
      "progress",
      "background",
      "subagents",
    ],
    additionalProperties: false,
  }

  return Rpc.define({
    id: "codex-acp",
    methods: {
      list: {
        input: { type: "object", additionalProperties: false },
        output: {
          type: "object",
          properties: { tasks: { type: "array", items: taskSchema } },
          required: ["tasks"],
          additionalProperties: false,
        },
      },
    },
    events: {},
  })
}
