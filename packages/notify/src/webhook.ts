import type { WebhookConfig } from "./config"
import type { Alert } from "./history"

const TITLES: Record<Alert["event"], string> = {
  permission: "OpenCode needs permission",
  question: "OpenCode has a question",
  error: "OpenCode error",
  idle: "OpenCode has stopped",
}

/** Posts alerts to a URL. Problems with the request must never stop a popup. */
export class Webhook {
  constructor(
    private readonly config: WebhookConfig,
    private readonly log: (message: string) => void,
  ) {}

  wants(event: Alert["event"]): boolean {
    return this.config.url !== null && this.config.events.includes(event)
  }

  async send(alert: Alert & { timestamp: string }): Promise<void> {
    if (!this.config.url || !this.wants(alert.event)) return

    // The URL is a secret, so it is left out of the log
    try {
      const response = await fetch(this.config.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookBody(new URL(this.config.url), alert)),
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) this.log(`Webhook failed: HTTP ${response.status}`)
    } catch (err) {
      this.log(`Webhook failed: ${err instanceof Error ? err.name : "unknown error"}`)
    }
  }
}

/** Slack and Discord only accept their own message formats. Anything else gets the alert itself. */
export function webhookBody(url: URL, alert: Alert & { timestamp: string }): object {
  const tool = alert.tool ? ` (${alert.tool})` : ""
  const session = alert.sessionID ? `\nSession: ${alert.sessionID}` : ""
  const text = `${TITLES[alert.event]}${tool}: ${alert.message}${session}`

  // The message comes from the agent, so make sure it can't mention people or channels
  if (url.hostname === "hooks.slack.com") {
    return { text: text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") }
  }
  if (/(^|\.)discord(app)?\.com$/.test(url.hostname)) {
    return { content: text.slice(0, 2000), allowed_mentions: { parse: [] } }
  }
  return alert
}
