import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import type { HistoryConfig } from "./config"

/** Something the user should know about. */
export interface Alert {
  event: "permission" | "question" | "error" | "idle"
  message: string
  /** What asked for permission, such as "bash" */
  tool?: string
  sessionID?: string
}

export interface HistoryEntry extends Alert {
  timestamp: string
  /** False if another popup was already open, or this platform has no popups */
  shown: boolean
  /** How the popup ended, such as "accept", "dismissed" or "timeout" */
  response: string | null
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Appends one JSON line per popup. Problems with the file must never stop a popup. */
export class History {
  private readonly file: string | null = null

  constructor(
    config: HistoryConfig,
    private readonly log: (message: string) => void,
  ) {
    if (!config.enabled) return

    const path = config.path ?? "~/.config/opencode/opencode-notify.log"
    this.file = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path
    this.attempt((file) => {
      mkdirSync(dirname(file), { recursive: true })
      if (config.retentionDays > 0) prune(file, Date.now() - config.retentionDays * DAY_MS)
    })
  }

  record(entry: HistoryEntry): void {
    // Commands can contain secrets, so only the user may read the file
    this.attempt((file) => appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 }))
  }

  private attempt(action: (file: string) => void): void {
    if (!this.file) return
    try {
      action(this.file)
    } catch (err) {
      this.log(`Error writing history: ${err}`)
    }
  }
}

function prune(file: string, cutoff: number): void {
  if (!existsSync(file)) return

  const lines = readFileSync(file, "utf-8").split("\n").filter(Boolean)
  const kept = lines.filter((line) => !isOlderThan(line, cutoff))
  if (kept.length === lines.length) return

  // Replace the file in one step, so a crash can't leave half of it
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, kept.map((line) => `${line}\n`).join(""), { mode: 0o600 })
  renameSync(temporary, file)
}

function isOlderThan(line: string, cutoff: number): boolean {
  try {
    return Date.parse(JSON.parse(line).timestamp) < cutoff
  } catch {
    return false
  }
}
