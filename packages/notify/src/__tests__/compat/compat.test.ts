import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import recorded from "./events.json"

/**
 * Replays events recorded from real OpenCode releases into the built package, loaded the way each
 * release loads it. The notification command is a stub that logs one line per notification.
 *
 * Set NOTIFY_PACKAGE_DIR to test an unpacked release instead of this checkout.
 */

type Host = { loader: string; permission: object[]; question: object[] }
const hosts = Object.entries(recorded as Record<string, Host>)
const root = resolve(import.meta.dir, "../../..")
const temp = mkdtempSync(join(tmpdir(), "opencode-notify-compat-"))
const packageDir = join(temp, "package")
const bin = join(temp, "bin")

function script(file: string, body: string) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
}

beforeAll(async () => {
  if (process.env.NOTIFY_PACKAGE_DIR) {
    cpSync(process.env.NOTIFY_PACKAGE_DIR, packageDir, { recursive: true })
  } else {
    await Bun.$`bun run build:js --outdir ${join(packageDir, "dist")}`.cwd(root).quiet()
    cpSync(join(root, "package.json"), join(packageDir, "package.json"))
  }

  const notifier = `echo "$*" | tr '\\n' ' ' >> "$NOTIFY_LOG"; echo >> "$NOTIFY_LOG"; echo "$NOTIFY_RESPONSE"`
  script(join(packageDir, "dist/OpenCodeNotifier.app/Contents/MacOS/opencode-notifier"), notifier) // macOS
  // notify-send prints only the clicked action
  script(
    join(bin, "notify-send"),
    `[ "$1" = --version ] && exit 0; ${notifier.replace("$NOTIFY_RESPONSE", "$NOTIFY_ACTION")}`,
  ) // Linux
  // Report another app as focused, and never touch the real desktop.
  script(join(bin, "osascript"), "echo SomeOtherApp")
  for (const command of ["open", "wmctrl", "xdotool"]) script(join(bin, command), "exit 1")
})

afterAll(() => rmSync(temp, { recursive: true, force: true }))

async function replay(
  loader: string,
  events: object[],
  response = { action: "dismissed", activated: false },
  config?: object,
) {
  const home = mkdtempSync(join(temp, "home-"))
  if (config) {
    mkdirSync(join(home, ".config/opencode"), { recursive: true })
    writeFileSync(join(home, ".config/opencode/opencode-notify.json"), JSON.stringify(config))
  }
  const log = join(home, "notifications.log")
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, "host.ts"), packageDir, loader, JSON.stringify(events)],
    {
      env: {
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin`,
        NOTIFY_LOG: log,
        NOTIFY_RESPONSE: JSON.stringify(response),
        NOTIFY_ACTION: response.activated ? response.action : "",
      },
      stderr: "inherit",
    },
  )
  const output = await new Response(child.stdout).text()
  const result = JSON.parse(output.trim().split("\n").at(-1)!) as { error?: string; replies: any[] }
  const notifications = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []
  return { ...result, notifications, home }
}

/** The same request again under new IDs, as when the agent runs two tools at once. */
const another = (events: object[]) => JSON.parse(JSON.stringify(events).replaceAll('"per_', '"per_2')) as object[]

describe.skipIf(process.platform === "win32")("packaged plugin", () => {
  for (const [version, host] of hosts) {
    describe(`OpenCode ${version}`, () => {
      test("shows one notification for a permission request", async () => {
        const { error, notifications } = await replay(host.loader, host.permission)
        expect(error).toBeUndefined()
        expect(notifications).toHaveLength(1)
        expect(notifications[0]).toContain("echo compat")
      })

      test("shows one notification for a question", async () => {
        const { error, notifications } = await replay(host.loader, host.question)
        expect(error).toBeUndefined()
        expect(notifications).toHaveLength(1)
        expect(notifications[0]).toContain("Which colour?")
      })

      test("ignores a repeated event", async () => {
        for (const events of [host.permission, host.question]) {
          const { error, notifications } = await replay(host.loader, [...events, ...events])
          expect(error).toBeUndefined()
          expect(notifications).toHaveLength(1)
        }
      })

      test("sends the clicked answer back", async () => {
        const { replies } = await replay(host.loader, host.permission, { action: "accept", activated: true })
        const asked: any = host.permission.find((event: any) => event.type === "permission.asked")
        const { id, sessionID } = asked.properties ?? asked.data
        expect(replies).toEqual([{ sessionID, requestID: id, reply: "once" }])
      })

      // Known gap: a request that arrives while a popup is open gets none, by design so far.
      // Fixing it means choosing between a queue and several popups at once.
      test.failing("shows a notification for each of two simultaneous requests", async () => {
        const { notifications } = await replay(host.loader, [...host.permission, ...another(host.permission)])
        expect(notifications).toHaveLength(2)
      })
    })
  }

  describe("history", () => {
    for (const [version, host] of [hosts[0]!, hosts.at(-1)!]) {
      test(`records popups and skipped requests on OpenCode ${version}`, async () => {
        const answer = { action: "reject", activated: true }
        const events = [...host.permission, ...another(host.permission)]
        const { home } = await replay(host.loader, events, answer, {
          history: { enabled: true, path: "~/history.log" },
        })
        const lines = readFileSync(join(home, "history.log"), "utf8").trim().split("\n")
        const common = {
          timestamp: expect.any(String),
          event: "permission",
          tool: expect.stringMatching(/^(bash|shell)$/), // V2 renamed it
          message: expect.stringContaining("echo compat"),
          sessionID: expect.stringMatching(/^ses/),
        }
        // The skipped request is written first, because the first popup is still open
        expect(lines.map((line) => JSON.parse(line))).toEqual([
          { ...common, shown: false, response: null },
          { ...common, shown: true, response: "reject" },
        ])
      })
    }
  })

  describe("webhook", () => {
    const received: any[] = []
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        received.push(await request.json())
        return new Response()
      },
    })
    afterAll(() => server.stop(true))
    const [, host] = hosts.at(-1)!
    const url = server.url.href

    test("receives every request, including one that got no popup", async () => {
      received.length = 0
      const events = [...host.permission, ...another(host.permission)]
      const { notifications } = await replay(host.loader, events, undefined, {
        webhook: { url, events: ["permission"] },
      })
      expect(notifications).toHaveLength(1)
      expect(received.map(({ event, message }) => [event, message])).toEqual([
        ["permission", "echo compat"],
        ["permission", "echo compat"],
      ])
    })

    test("receives idle alerts without notifyOnIdle", async () => {
      received.length = 0
      const idle = [{ type: "session.execution.succeeded", data: { sessionID: "ses_1" } }]
      const { notifications } = await replay(host.loader, [...idle, ...idle], undefined, { webhook: { url } })
      expect(notifications).toHaveLength(0)
      expect(received).toEqual([
        { timestamp: expect.any(String), event: "idle", message: expect.any(String), sessionID: "ses_1" },
      ])
    })

    test("receives nothing during quiet hours", async () => {
      received.length = 0
      const quietHours = { enabled: true, start: "00:00", end: "24:00" }
      await replay(host.loader, host.permission, undefined, { webhook: { url }, quietHours })
      expect(received).toEqual([])
    })
  })

  describe("timeouts", () => {
    const [, host] = hosts.at(-1)!
    const events: Record<string, object[]> = {
      permission: host.permission,
      question: host.question,
      error: [{ type: "session.execution.failed", data: { sessionID: "ses_1", error: { message: "Failed" } } }],
      idle: [{ type: "session.execution.succeeded", data: { sessionID: "ses_1" } }],
    }
    const flag = (seconds: number) =>
      process.platform === "darwin" ? `-timeout ${seconds} ` : `--expire-time=${seconds * 1000} `

    for (const [index, kind] of Object.keys(events).entries()) {
      test(`uses the configured timeout for ${kind}`, async () => {
        const timeout = { permission: 11, question: 12, error: 13, idle: 14 }
        const { notifications } = await replay(host.loader, events[kind], undefined, {
          notifyOnIdle: kind === "idle",
          timeout,
        })
        expect(notifications).toHaveLength(1)
        expect(notifications[0]).toContain(flag(11 + index))
      })
    }

    test("sets no timeout by default", async () => {
      const { notifications } = await replay(host.loader, host.permission)
      expect(notifications[0]).not.toMatch(/-timeout|--expire-time/)
    })
  })
})
