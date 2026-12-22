import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export interface SoundConfig {
  permission: string
  error: string
}

/** Seconds before each kind of popup closes by itself. 0 leaves it open. */
export interface TimeoutConfig {
  permission: number
  question: number
  error: number
  idle: number
}

/** A JSON Lines log of every popup. */
export interface HistoryConfig {
  enabled: boolean
  /** Log file, or null for ~/.config/opencode/opencode-notify.log */
  path: string | null
  /** Delete entries older than this many days at startup. 0 keeps everything. */
  retentionDays: number
}

/** Also send alerts to a URL, such as a Slack or Discord webhook. */
export interface WebhookConfig {
  url: string | null
  events: Array<"permission" | "question" | "error" | "idle">
}

export interface QuietHoursConfig {
  enabled: boolean
  start: string // HH:MM format
  end: string
}

export interface Config {
  sounds: SoundConfig
  timeout: TimeoutConfig
  history: HistoryConfig
  webhook: WebhookConfig
  quietHours: QuietHoursConfig
  notifyChildSessions: boolean
  terminal: string | null
  focusAfterAction: boolean
  notifyOnIdle: boolean
  /**
   * Use macOS Notification Centre instead of modal dialogs.
   *
   * Trade-offs:
   * - Native (default): Appears in Notification Centre, respects Do Not Disturb, single action button
   * - Modal: Bypasses DND, supports Accept/Reject/Dismiss buttons
   */
  nativeMacNotifications: boolean
}

const DEFAULT_CONFIG: Config = {
  sounds: {
    permission: "Submarine",
    error: "Basso",
  },
  timeout: {
    permission: 0,
    question: 0,
    error: 0,
    idle: 0,
  },
  history: {
    enabled: false,
    path: null,
    retentionDays: 30,
  },
  webhook: {
    url: null,
    events: ["permission", "question", "error", "idle"],
  },
  quietHours: {
    enabled: false,
    start: "22:00",
    end: "08:00",
  },
  notifyChildSessions: false,
  terminal: null,
  focusAfterAction: true,
  notifyOnIdle: false,
  nativeMacNotifications: true,
}

function getConfigPath(): string {
  return join(homedir(), ".config", "opencode", "opencode-notify.json")
}

export function loadConfig(): Config {
  const configPath = getConfigPath()

  if (!existsSync(configPath)) {
    return DEFAULT_CONFIG
  }

  try {
    const contents = readFileSync(configPath, "utf-8")
    const userConfig = JSON.parse(contents) as Partial<Config>
    return {
      ...DEFAULT_CONFIG,
      ...userConfig,
      sounds: { ...DEFAULT_CONFIG.sounds, ...userConfig.sounds },
      timeout: { ...DEFAULT_CONFIG.timeout, ...userConfig.timeout },
      history: { ...DEFAULT_CONFIG.history, ...userConfig.history },
      webhook: { ...DEFAULT_CONFIG.webhook, ...userConfig.webhook },
      quietHours: { ...DEFAULT_CONFIG.quietHours, ...userConfig.quietHours },
    }
  } catch {
    console.warn("[opencode-notify] Failed to parse config, using defaults")
    return DEFAULT_CONFIG
  }
}

function parseTime(time: string): { hours: number; minutes: number } {
  const [hours, minutes] = time.split(":").map(Number)
  return { hours, minutes }
}

export function isQuietHours(config: Config): boolean {
  if (!config.quietHours.enabled) {
    return false
  }

  const now = new Date()
  const currentMinutes = now.getHours() * 60 + now.getMinutes()

  const start = parseTime(config.quietHours.start)
  const end = parseTime(config.quietHours.end)

  const startMinutes = start.hours * 60 + start.minutes
  const endMinutes = end.hours * 60 + end.minutes

  // Handle overnight quiet hours (e.g., 22:00 – 08:00)
  if (startMinutes > endMinutes) {
    return currentMinutes >= startMinutes || currentMinutes < endMinutes
  }

  return currentMinutes >= startMinutes && currentMinutes < endMinutes
}
