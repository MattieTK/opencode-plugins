import { afterAll, describe, expect, test } from "bun:test"
import { Webhook, webhookBody } from "../webhook"

const alert = {
  timestamp: "2026-12-22T23:40:00.000Z",
  event: "permission" as const,
  tool: "bash",
  message: "echo <!channel> @everyone && true",
  sessionID: "ses_1",
}

describe("webhookBody", () => {
  test("sends the alert itself to an ordinary URL", () => {
    expect(webhookBody(new URL("https://example.com/hook"), alert)).toEqual(alert)
  })

  test("sends Slack a message that cannot mention anyone", () => {
    expect(webhookBody(new URL("https://hooks.slack.com/services/T/B/x"), alert)).toEqual({
      text: "OpenCode needs permission (bash): echo &lt;!channel&gt; @everyone &amp;&amp; true\nSession: ses_1",
    })
  })

  test("sends Discord a message that cannot mention anyone and fits its limit", () => {
    const body = webhookBody(new URL("https://discord.com/api/webhooks/1/x"), {
      ...alert,
      message: "x".repeat(3000),
    }) as { content: string; allowed_mentions: object }
    expect(body.content).toHaveLength(2000)
    expect(body.allowed_mentions).toEqual({ parse: [] })
  })

  test("only treats Slack's and Discord's own hosts as theirs", () => {
    expect(webhookBody(new URL("https://notdiscord.com/api/webhooks/1/x"), alert)).toEqual(alert)
    expect(webhookBody(new URL("https://hooks.slack.com.example.com/x"), alert)).toEqual(alert)
  })
})

describe("Webhook", () => {
  const received: unknown[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      received.push(await request.json())
      return new Response(null, { status: new URL(request.url).pathname === "/fail" ? 500 : 204 })
    },
  })
  afterAll(() => server.stop(true))

  const send = async (path: string, events: Array<"permission" | "error"> = ["permission"]) => {
    const messages: string[] = []
    received.length = 0
    const url = path.startsWith("http") || !path.startsWith("/") ? path : new URL(path, server.url).href
    await new Webhook({ url, events }, (message) => messages.push(message)).send(alert)
    return messages
  }

  test("posts events that are listed", async () => {
    expect(await send("/secret")).toEqual([])
    expect(received).toEqual([alert])
  })

  test("ignores events that are not listed", async () => {
    await send("/secret", ["error"])
    expect(received).toEqual([])
  })

  test("logs failures without the URL, and never throws", async () => {
    expect(await send("/fail")).toEqual(["Webhook failed: HTTP 500"])
    for (const url of ["not a url secret", "http://127.0.0.1:1/secret"]) {
      const messages = await send(url)
      expect(messages).toHaveLength(1)
      expect(messages[0]).toStartWith("Webhook failed: ")
      expect(messages[0]).not.toContain("secret")
    }
  })
})
