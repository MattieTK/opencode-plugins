import { execFile } from "node:child_process"
import type { Notifier, NotificationOptions, NotificationResult } from "./types"

const DISMISSED: NotificationResult = { action: "dismissed", activated: false }

// Some desktops move an ignored popup to a tray without reporting it as closed. Only one popup is
// shown at a time, so waiting forever would block every later one. macOS banners have the same limit.
const MAX_SECONDS = 300

/**
 * Linux notifier using notify-send.
 * Shows action buttons with libnotify 0.8 or later, and a plain popup with older versions.
 */
export class LinuxNotifier implements Notifier {
  async isAvailable(): Promise<boolean> {
    return new Promise((resolve) => {
      execFile("notify-send", ["--version"], { timeout: 1000 }, (error) => resolve(!error))
    })
  }

  async notify(options: NotificationOptions): Promise<NotificationResult> {
    const title = options.subtitle ? `${options.title}: ${options.subtitle}` : options.title
    const expiry = options.timeout ? [`--expire-time=${options.timeout * 1000}`] : []
    // "--" because the text comes from the agent and may start with a dash
    const popup = [...expiry, "--", title, options.message]

    if (options.actions?.length) {
      const buttons = options.actions.map((label) => `--action=${label.toLowerCase()}=${label}`)
      const result = await this.run([...buttons, ...popup], options.timeout || MAX_SECONDS)
      if (result) return result
      // Older versions reject --action, so show the popup without buttons
    }

    await this.run(popup, MAX_SECONDS)
    return DISMISSED
  }

  /** Run notify-send, which prints the clicked action. Returns null if it failed. */
  private run(args: string[], seconds: number): Promise<NotificationResult | null> {
    return new Promise((resolve) => {
      // notify-send closes its popup when it gets SIGINT
      execFile("notify-send", args, { timeout: seconds * 1000, killSignal: "SIGINT" }, (error, stdout) => {
        const action = stdout.trim()
        if (action) resolve({ action, activated: true })
        else if (error && !error.killed) resolve(null)
        else resolve(DISMISSED)
      })
    })
  }
}
