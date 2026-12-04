/**
 * Minimal ACP (Agent Client Protocol) v1 client over stdio.
 *
 * We deliberately avoid @agentclientprotocol/sdk here: plugins live in the
 * global OpenCode config where dependency resolution is not guaranteed, and
 * the ACP stdio transport is just newline-delimited JSON-RPC 2.0.
 */
import { spawn } from "node:child_process"

const PROTOCOL_VERSION = 1

function errorMessage(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

function rpcError(message) {
  const e = new Error(message)
  e.name = "AcpError"
  return e
}

export class AcpClient {
  constructor(options) {
    this.command = options.command
    this.args = options.args ?? []
    this.cwd = options.cwd
    this.env = options.env ?? {}
    this.onUpdate = options.onUpdate ?? (() => {})
    this.onPermission = options.onPermission ?? (async () => ({
      outcome: "selected",
      optionId: "allow_once",
    }))
    this.onFsRead = options.onFsRead
    this.onFsWrite = options.onFsWrite
    this.onLog = options.onLog ?? (() => {})

    this.child = null
    this.buffer = ""
    this.stderrTail = ""
    this.pending = new Map()
    this.nextId = 1
    this.sessionId = undefined
    this.closed = false
  }

  start() {
    this.child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: { ...process.env, ...this.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      // npm shims on Windows are .cmd/.ps1 scripts and need a shell.
      shell: process.platform === "win32",
    })

    this.child.stdout.setEncoding("utf8")
    this.child.stdout.on("data", (chunk) => {
      this.buffer += chunk
      let index = this.buffer.indexOf("\n")
      while (index !== -1) {
        const line = this.buffer.slice(0, index)
        this.buffer = this.buffer.slice(index + 1)
        if (line.trim()) this._handleLine(line)
        index = this.buffer.indexOf("\n")
      }
    })

    this.child.stderr.setEncoding("utf8")
    this.child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000)
      this.onLog(chunk)
    })

    this.child.stdin.on("error", (error) => {
      this.onLog(`stdin error: ${errorMessage(error)}\n`)
    })
    this.child.on("error", (error) => this._failAll(error))
    this.child.on("exit", (code, signal) => {
      if (!this.closed) {
        this._failAll(
          rpcError(
            `codex-acp exited (code=${code ?? "null"}, signal=${signal ?? "null"})` +
              (this.stderrTail.trim() ? `: ${this.stderrTail.trim()}` : ""),
          ),
        )
      }
    })
    return this
  }

  _send(message) {
    if (!this.child?.stdin?.writable) throw rpcError("codex-acp stdin is not writable")
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  _handleLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      this.onLog(`invalid ACP JSON: ${line.slice(0, 500)}\n`)
      return
    }
    if (!message || typeof message !== "object") return

    if (
      message.id !== undefined &&
      (Object.prototype.hasOwnProperty.call(message, "result") ||
        Object.prototype.hasOwnProperty.call(message, "error"))
    ) {
      const entry = this.pending.get(message.id)
      if (!entry) return
      this.pending.delete(message.id)
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort)
      }
      if (message.error) {
        const data = message.error.data ? `: ${JSON.stringify(message.error.data)}` : ""
        entry.reject(rpcError(`ACP error ${message.error.code}: ${message.error.message}${data}`))
      } else {
        entry.resolve(message.result)
      }
      return
    }

    if (message.method) void this._handleIncoming(message)
  }

  async _handleIncoming(message) {
    const reply = (result) => {
      try {
        this._send({ jsonrpc: "2.0", id: message.id, result })
      } catch (error) {
        this.onLog(`failed to reply to ${message.method}: ${errorMessage(error)}\n`)
      }
    }
    const fail = (text) => {
      try {
        this._send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32603, message: text },
        })
      } catch (error) {
        this.onLog(`failed to reply to ${message.method}: ${errorMessage(error)}\n`)
      }
    }

    if (message.id === undefined) {
      if (message.method === "session/update") {
        try {
          await this.onUpdate(message.params?.update, message.params?.sessionId)
        } catch (error) {
          this.onLog(`session/update handler failed: ${errorMessage(error)}\n`)
        }
      }
      return
    }

    try {
      switch (message.method) {
        case "session/request_permission": {
          const outcome = await this.onPermission(message.params ?? {})
          reply({ outcome })
          break
        }
        case "fs/read_text_file": {
          if (!this.onFsRead) throw new Error("filesystem reads are not supported by this client")
          reply(await this.onFsRead(message.params ?? {}))
          break
        }
        case "fs/write_text_file": {
          if (!this.onFsWrite) throw new Error("filesystem writes are not supported by this client")
          await this.onFsWrite(message.params ?? {})
          reply({})
          break
        }
        default:
          fail(`Unsupported client method: ${message.method}`)
      }
    } catch (error) {
      fail(errorMessage(error))
    }
  }

  request(method, params, signal) {
    if (this.closed) return Promise.reject(rpcError("ACP client is closed"))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, signal, onAbort: undefined }
      this.pending.set(id, entry)

      if (signal) {
        if (signal.aborted) {
          this.pending.delete(id)
          reject(signal.reason ?? rpcError("aborted"))
          return
        }
        entry.onAbort = () => {
          this.pending.delete(id)
          if (this.sessionId) {
            try {
              this.notify("session/cancel", { sessionId: this.sessionId })
            } catch {
              // process may already be gone
            }
          }
          reject(signal.reason ?? rpcError("aborted"))
        }
        signal.addEventListener("abort", entry.onAbort, { once: true })
      }

      try {
        this._send({ jsonrpc: "2.0", id, method, params: params ?? {} })
      } catch (error) {
        this.pending.delete(id)
        if (signal && entry.onAbort) signal.removeEventListener("abort", entry.onAbort)
        reject(error)
      }
    })
  }

  notify(method, params) {
    this._send({ jsonrpc: "2.0", method, params: params ?? {} })
  }

  async initialize() {
    const result = await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: "opencode-codex-acp-plugin", version: "1.0.0" },
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
      },
    })
    return result
  }

  async newSession(cwd) {
    const result = await this.request("session/new", { cwd, mcpServers: [] })
    this.sessionId = result?.sessionId
    if (!this.sessionId) throw rpcError("codex-acp did not return a sessionId")
    return this.sessionId
  }

  async setMode(sessionId, modeId) {
    return this.request("session/set_mode", { sessionId, modeId })
  }

  async prompt(sessionId, text, signal) {
    return this.request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text }] },
      signal,
    )
  }

  _failAll(error) {
    for (const entry of this.pending.values()) {
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort)
      }
      entry.reject(error)
    }
    this.pending.clear()
  }

  close() {
    if (this.closed) return
    this.closed = true
    try {
      this.child?.stdin?.end()
    } catch {
      // ignore
    }
    const pid = this.child?.pid
    if (pid) {
      if (process.platform === "win32") {
        spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        })
      } else {
        this.child.kill("SIGTERM")
      }
    }
    this._failAll(rpcError("ACP client closed"))
  }
}
