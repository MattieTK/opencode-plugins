import type { Notifier, NotificationOptions, NotificationResult } from "./types"
import type { Config } from "../config"
import { MacOSNotifier } from "./macos"
import { MacOSNativeNotifier } from "./macos-native"
import { LinuxNotifier } from "./linux"
import { WindowsNotifier } from "./windows"

export type { NotificationOptions, NotificationResult, NotificationAction } from "./types"

/**
 * Platform notification dispatcher.
 * Selects the appropriate notifier for the current platform.
 */
export class NotificationDispatcher {
  private notifier: Notifier | null = null
  private initialised = false
  private config: Config | null = null

  async initialise(config?: Config): Promise<boolean> {
    if (this.initialised) {
      return this.notifier !== null
    }

    this.initialised = true
    this.config = config ?? null
    const platform = process.platform

    if (platform === "darwin") {
      // Try native notifications first if configured
      if (this.config?.nativeMacNotifications) {
        const native = new MacOSNativeNotifier()
        if (await native.isAvailable()) {
          this.notifier = native
          return true
        }
        // Fall through to CFUserNotification if node-notifier unavailable
      }

      const macos = new MacOSNotifier()
      if (await macos.isAvailable()) {
        this.notifier = macos
        return true
      }
    }

    if (platform === "linux") {
      const linux = new LinuxNotifier()
      if (await linux.isAvailable()) {
        this.notifier = linux
        return true
      }
    }

    if (platform === "win32") {
      const windows = new WindowsNotifier()
      if (await windows.isAvailable()) {
        this.notifier = windows
        return true
      }
    }

    console.warn(`[opencode-notify] No notification backend available for platform: ${platform}`)
    return false
  }

  /** Without focusAfterAction, popups get a Focus button instead. */
  private get offersFocus(): boolean {
    return this.config?.focusAfterAction === false
  }

  async notify(options: NotificationOptions): Promise<NotificationResult> {
    if (!this.notifier) {
      const available = await this.initialise()
      if (!available || !this.notifier) {
        return { action: "dismissed", activated: false }
      }
    }

    // The macOS app brings this app to the front after any click, so leave it out when that isn't wanted
    const activateBundleId = this.offersFocus ? undefined : options.activateBundleId
    return this.notifier.notify({ ...options, activateBundleId })
  }

  /**
   * Show a permission request notification with Accept, Always, Reject and Dismiss buttons.
   */
  async showPermissionRequest(
    tool: string,
    command: string,
    sound?: string,
    activateBundleId?: string,
  ): Promise<NotificationResult> {
    const close = this.offersFocus ? "Focus" : "Dismiss"
    return this.notify({
      title: "Opencode Permission Request",
      timeout: this.config?.timeout.permission,
      subtitle: tool,
      message: command.length > 100 ? command.slice(0, 100) + "…" : command,
      sound,
      // macOS dialogs only have room for three buttons
      actions: ["Accept", ...(this.notifier instanceof MacOSNotifier ? [] : ["Always"]), "Reject", close],
      activateBundleId,
    })
  }

  /**
   * Show a session completion notification.
   */
  async showSessionComplete(message: string, sound?: string, activateBundleId?: string): Promise<NotificationResult> {
    return this.notify({
      title: "Opencode",
      actions: this.offersFocus ? ["Focus", "Dismiss"] : undefined,
      timeout: this.config?.timeout.idle,
      message,
      sound,
      activateBundleId,
    })
  }

  /**
   * Show an error notification.
   */
  async showError(message: string, sound?: string, activateBundleId?: string): Promise<NotificationResult> {
    return this.notify({
      title: "Opencode Error",
      actions: this.offersFocus ? ["Focus", "Dismiss"] : undefined,
      timeout: this.config?.timeout.error,
      message,
      sound,
      activateBundleId,
    })
  }

  /**
   * Show a question notification (from AskUserQuestion tool).
   * Returns the result so the caller can activate the terminal.
   */
  async showQuestion(question: string, sound?: string, activateBundleId?: string): Promise<NotificationResult> {
    return this.notify({
      title: "Opencode Question",
      timeout: this.config?.timeout.question,
      message: question,
      sound,
      actions: [this.offersFocus ? "Focus" : "View", "Dismiss"],
      activateBundleId,
    })
  }
}
