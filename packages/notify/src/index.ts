import type { Plugin } from "@opencode-ai/plugin"
import { appendFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { loadConfig, isQuietHours, type Config } from "./config"
import { detectTerminal, isTerminalFocused, focusTerminal } from "./terminal"
import { History, type Alert } from "./history"
import { Webhook } from "./webhook"
import { NotificationDispatcher, type NotificationResult } from "./notify"

// Debug logging to file (TUI hides console output)
const LOG_FILE = join(homedir(), ".opencode-notify.log")
function log(message: string): void {
  const timestamp = new Date().toISOString()
  appendFileSync(LOG_FILE, `${timestamp} ${message}\n`)
}

// Log immediately when module is loaded
log("Module loaded")

/**
 * Opencode Notify Plugin
 *
 * Provides native OS notifications with actionable buttons
 * when Opencode needs user input.
 */
export const opencodeNotifyPlugin: Plugin = async ({ client }) => {
  const config = loadConfig()
  const terminal = detectTerminal(config.terminal)
  const dispatcher = new NotificationDispatcher()

  // Track tool calls we've already shown notifications for
  const notifiedToolCalls = new Set<string>()

  // Permission and question request IDs we've already handled, in case the host repeats an event
  const seenRequests = new Set<string>()

  // Only show one notification at a time - user will focus app after first one
  let isShowingNotification = false

  // Track whether we've already notified for idle state (reset when agent becomes active)
  let hasNotifiedIdle = false

  const history = new History(config.history, log)
  const webhook = new Webhook(config.webhook, log)

  /**
   * Send an alert to the webhook, show its popup unless that should be suppressed, and record the
   * popup. Returns null if no popup was shown. Permission requests and questions are shown one at a time.
   */
  async function present(alert: Alert, show: () => Promise<NotificationResult>): Promise<NotificationResult | null> {
    if (shouldSuppress(config, false)) {
      log("Suppressed by config")
      return null
    }

    const timestamp = new Date().toISOString()

    // A webhook reaches people who are elsewhere, so it doesn't depend on what is on this screen
    void webhook.send({ timestamp, ...alert })

    if (alert.event === "idle" && !config.notifyOnIdle) return null

    if (isTerminalFocused(terminal)) {
      log("Terminal is focused, skipping")
      return null
    }

    const needsAnswer = alert.event === "permission" || alert.event === "question"

    if (needsAnswer && isShowingNotification) {
      log("Already showing a notification, skipping")
      history.record({ timestamp, ...alert, shown: false, response: null })
      return null
    }

    log(`Showing ${alert.event} notification: ${alert.message.slice(0, 50)}`)
    if (needsAnswer) isShowingNotification = true

    try {
      const result = await show()
      log(`Result: action=${result.action}, activated=${result.activated}`)
      history.record({ timestamp, ...alert, shown: available, response: result.action.toLowerCase() })
      return result
    } catch (err) {
      log(`Error showing notification: ${err}`)
      return null
    } finally {
      if (needsAnswer) isShowingNotification = false
    }
  }

  async function presentQuestion(question: string | undefined, sessionID?: string): Promise<void> {
    const message = question ?? "Opencode has a question for you"
    const result = await present({ event: "question", message, sessionID }, () =>
      dispatcher.showQuestion(message, config.sounds.permission, terminal.bundleId),
    )

    // Focus terminal if config allows and action was not dismiss
    if (result?.activated && config.focusAfterAction && result.action.toLowerCase() !== "dismiss") {
      focusTerminal(terminal)
    }
  }

  // Initialise the notification backend
  const available = await dispatcher.initialise(config)
  if (!available) {
    log("No notification backend available for this platform.")
  }

  log("Initialised")

  return {
    // NOTE: The permission.ask hook is defined in the SDK types but opencode
    // does NOT call it. Instead, opencode fires a "permission.asked" EVENT.
    // We keep this hook for future compatibility if opencode starts using it.
    "permission.ask": async (input, output) => {
      log("HOOK CALLED: permission.ask")
      // Agent is active, reset idle notification state
      hasNotifiedIdle = false

      const patterns = Array.isArray(input.pattern) ? input.pattern.join(", ") : (input.pattern ?? "")

      log(`permission.ask: id=${input.id}, type=${input.type}, pattern=${patterns}`)

      const message = patterns || input.title || "Permission requested"
      const result = await present({ event: "permission", tool: input.type, message, sessionID: input.sessionID }, () =>
        dispatcher.showPermissionRequest(input.type, message, config.sounds.permission, terminal.bundleId),
      )
      // Leave status as "ask" to let the terminal handle it
      if (!result) return

      const action = result.action.toLowerCase()

      if (action === "accept") {
        output.status = "allow"
      } else if (action === "always") {
        // The hook only supports "allow" for one-time approval
        // For "always", we allow once and focus terminal for user to confirm persistence
        output.status = "allow"
        if (config.focusAfterAction) {
          focusTerminal(terminal)
        }
      } else if (action === "reject") {
        output.status = "deny"
      }
      // For "dismissed" or unknown, leave status as "ask" (default)

      // Focus terminal if config allows and action was approved
      if (result.activated && config.focusAfterAction && (action === "accept" || action === "always")) {
        focusTerminal(terminal)
      }
    },

    // Handle events from the opencode event stream
    event: async ({ event }) => {
      log(`EVENT RECEIVED: ${event.type}`)

      // Handle permission.asked event
      // NOTE: This is what opencode actually fires for permission requests.
      // The permission.ask HOOK is not called - only this EVENT is fired.
      // Cast to string because permission.asked isn't in SDK types yet.
      const eventType = event.type as string
      if (eventType === "permission.asked") {
        hasNotifiedIdle = false

        const props = (event as { properties: unknown }).properties as {
          id?: string
          sessionID?: string
          permission?: string
          patterns?: string[]
          metadata?: Record<string, unknown>
        }

        log(`permission.asked: id=${props.id}, permission=${props.permission}, patterns=${props.patterns?.join(", ")}`)

        if (props.id) {
          if (seenRequests.has(props.id)) return
          seenRequests.add(props.id)
        }

        const permissionType = props.permission ?? "Permission"
        const message = props.patterns?.join(", ") || "Permission requested"
        const result = await present(
          { event: "permission", tool: permissionType, message, sessionID: props.sessionID },
          () => dispatcher.showPermissionRequest(permissionType, message, config.sounds.permission, terminal.bundleId),
        )
        if (!result) return

        // Map notification action to permission response
        const action = result.action.toLowerCase()
        let reply: "once" | "always" | "reject" | null = null

        if (action === "accept") {
          reply = "once"
        } else if (action === "always") {
          reply = "always"
        } else if (action === "reject") {
          reply = "reject"
        }

        // Send permission reply via SDK client
        if (reply && props.id && props.sessionID) {
          try {
            log(`Sending permission reply: ${reply} for ${props.id} (session: ${props.sessionID})`)
            await client.postSessionIdPermissionsPermissionId({
              path: {
                id: props.sessionID,
                permissionID: props.id,
              },
              body: {
                response: reply,
              },
            })
            log(`Permission reply sent successfully`)
          } catch (replyErr) {
            log(`Error sending permission reply: ${replyErr}`)
          }
        }

        // Focus terminal if config allows and action was not dismiss
        // "view" means user clicked notification body to open terminal
        if (result.activated && config.focusAfterAction && action !== "dismissed") {
          focusTerminal(terminal)
        }
        return
      }

      // Handle question.asked event
      // NOTE: This fires once per request, when the question is shown. Matching the "question"
      // tool in tool.execute.before instead would hold the question back until the popup closes,
      // because opencode awaits that hook.
      if (eventType === "question.asked") {
        hasNotifiedIdle = false

        const props = (event as { properties: unknown }).properties as {
          id: string
          sessionID?: string
          questions?: Array<{ question?: string }>
        }

        log(`question.asked: id=${props.id}`)

        if (seenRequests.has(props.id)) return
        seenRequests.add(props.id)

        await presentQuestion(props.questions?.[0]?.question, props.sessionID)
        return
      }

      // V2 only: the agent is active again, reset idle notification state
      if (eventType === "session.execution.started") {
        hasNotifiedIdle = false
        return
      }

      switch (event.type) {
        case "message.part.updated": {
          // Agent is active, reset idle notification state
          hasNotifiedIdle = false

          // Tool call parts come through this event
          const props = event.properties as {
            part?: {
              id?: string
              sessionID?: string
              type?: string
              tool?: string
              state?: { status?: string }
              input?: { questions?: Array<{ question?: string }> }
            }
          }

          const part = props.part

          if (
            part?.type === "tool" &&
            part?.tool?.toLowerCase() === "askuserquestion" &&
            part?.state?.status === "pending"
          ) {
            const callId = part.id ?? `part-AskUserQuestion-${Date.now()}`
            if (notifiedToolCalls.has(callId)) {
              log(` Already notified for question: ${callId}`)
              return
            }
            notifiedToolCalls.add(callId)

            log(` message.part.updated: AskUserQuestion detected, id=${callId}`)

            await presentQuestion(part.input?.questions?.[0]?.question, part.sessionID)
          }
          break
        }

        case "message.updated": {
          // Agent is active, reset idle notification state
          hasNotifiedIdle = false

          // Check for AskUserQuestion tool calls in assistant messages
          const info = event.properties.info

          if (info.role !== "assistant") {
            return
          }

          // Look for pending AskUserQuestion tool calls
          const parts = (info as { parts?: unknown[] }).parts

          if (!Array.isArray(parts) || parts.length === 0) {
            return
          }

          for (const part of parts) {
            const p = part as {
              type?: string
              tool?: string
              state?: { status?: string }
              input?: { questions?: Array<{ question?: string }> }
              id?: string
            }

            if (p.type === "tool" && p.tool?.toLowerCase() === "askuserquestion" && p.state?.status === "pending") {
              // Avoid duplicate notifications for the same tool call
              const callId = p.id ?? `${info.id}-AskUserQuestion`
              if (notifiedToolCalls.has(callId)) {
                log(` Already notified for question: ${callId}`)
                return
              }
              notifiedToolCalls.add(callId)

              log(` message.updated: AskUserQuestion detected, id=${callId}`)

              await presentQuestion(p.input?.questions?.[0]?.question, info.sessionID)
              return
            }
          }
          break
        }

        case "permission.updated": {
          // Fallback notification if permission.ask hook doesn't trigger
          // Shows notification and focuses terminal for user to respond there
          hasNotifiedIdle = false

          const props = event.properties
          const message = props.title ?? "Permission requested"
          const result = await present(
            { event: "permission", tool: props.type, message, sessionID: props.sessionID },
            () => dispatcher.showPermissionRequest(props.type, message, config.sounds.permission, terminal.bundleId),
          )

          // Focus terminal so user can respond to the permission there
          // (No HTTP reply needed - user responds directly in terminal)
          if (result?.activated && config.focusAfterAction && result.action.toLowerCase() !== "dismiss") {
            focusTerminal(terminal)
          }
          break
        }

        case "session.error": {
          const props = event.properties

          // Extract message from the error union type
          const errorData = props.error?.data as { message?: string } | undefined
          const message = errorData?.message ?? "An error occurred"
          await present({ event: "error", message, sessionID: props.sessionID }, () =>
            dispatcher.showError(message, config.sounds.error, terminal.bundleId),
          )
          break
        }

        case "session.idle": {
          if (!config.notifyOnIdle && !webhook.wants("idle")) {
            return
          }

          if (hasNotifiedIdle) {
            return
          }
          hasNotifiedIdle = true

          const message = "Agent has stopped and is waiting for input"
          await present({ event: "idle", message, sessionID: event.properties.sessionID }, () =>
            dispatcher.showSessionComplete(message, config.sounds.permission, terminal.bundleId),
          )
          break
        }
      }
    },

    // Handle AskUserQuestion tool calls (fallback if message.part.updated doesn't trigger)
    "tool.execute.before": async (input, output) => {
      log(`HOOK CALLED: tool.execute.before - ${input.tool}`)
      // Agent is active, reset idle notification state
      hasNotifiedIdle = false

      if (input.tool.toLowerCase() !== "askuserquestion") {
        return
      }

      const callId = input.callID ?? `tool-${Date.now()}`
      log(` tool.execute.before: AskUserQuestion, callID=${callId}`)

      // Check if already notified
      if (notifiedToolCalls.has(callId)) {
        log(` Already notified for question: ${callId}`)
        return
      }
      notifiedToolCalls.add(callId)

      // Extract question text from tool arguments
      const args = output.args as { questions?: Array<{ question?: string }> } | undefined
      await presentQuestion(args?.questions?.[0]?.question, input.sessionID)
    },
  }
}

function shouldSuppress(config: Config, isChildSession?: boolean): boolean {
  // Suppress during quiet hours
  if (isQuietHours(config)) {
    return true
  }

  // Suppress child session notifications unless configured
  if (isChildSession && !config.notifyChildSessions) {
    return true
  }

  return false
}

// Default export for opencode plugin loading
export default opencodeNotifyPlugin

// Export types for consumers
export type { Config } from "./config"
export type { NotificationOptions, NotificationResult } from "./notify"
