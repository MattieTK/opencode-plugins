import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { LinuxNotifier } from "../notify/linux"

/**
 * Runs a stub `notify-send` that behaves like libnotify's: it prints the clicked action, and older
 * versions reject --action. This does not prove that a Linux desktop displays the popup.
 */
describe.skipIf(process.platform === "win32")("LinuxNotifier", () => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-notify-linux-"))
  const calls = join(dir, "calls")
  const path = process.env.PATH

  beforeAll(() => {
    process.env.PATH = `${dir}${delimiter}${path}`
  })
  beforeEach(() => rmSync(calls, { force: true }))
  afterAll(() => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  })

  const stub = (body: string) => {
    const file = join(dir, "notify-send")
    writeFileSync(
      file,
      `#!/bin/sh\nfor arg; do printf '%s\\037' "$arg" >> '${calls}'; done; echo >> '${calls}'\n${body}\n`,
    )
    chmodSync(file, 0o755)
  }
  const recorded = () =>
    readFileSync(calls, "utf8")
      .split("\x1f\n")
      .slice(0, -1)
      .map((call) => call.split("\x1f"))

  const request = {
    title: "Opencode Permission Request",
    subtitle: "bash",
    message: "echo compat",
    actions: ["Accept", "Reject"],
  }

  test("is available when notify-send runs", async () => {
    stub("exit 0")
    expect(await new LinuxNotifier().isAvailable()).toBe(true)
    stub("exit 127")
    expect(await new LinuxNotifier().isAvailable()).toBe(false)
  })

  test("shows buttons and reports the clicked one", async () => {
    stub("echo reject")
    expect(await new LinuxNotifier().notify(request)).toEqual({ action: "reject", activated: true })
    expect(recorded()).toEqual([
      ["--action=accept=Accept", "--action=reject=Reject", "--", "Opencode Permission Request: bash", "echo compat"],
    ])
  })

  test("settles when the popup is closed without a click", async () => {
    stub("exit 0")
    expect(await new LinuxNotifier().notify(request)).toEqual({ action: "dismissed", activated: false })
    expect(recorded()).toHaveLength(1)
  })

  test("falls back to a plain popup when --action is not supported", async () => {
    stub('case "$1" in --action*) echo "Unknown option" >&2; exit 1;; esac')
    expect(await new LinuxNotifier().notify(request)).toEqual({ action: "dismissed", activated: false })
    expect(recorded().at(-1)).toEqual(["--", "Opencode Permission Request: bash", "echo compat"])
  })

  test("passes the message through unchanged", async () => {
    stub("exit 0")
    const marker = join(dir, "marker")
    const message = `--help "quoted" $HOME \`touch ${marker}\` $(touch ${marker})`
    await new LinuxNotifier().notify({ title: "Opencode", message })
    expect(recorded()).toEqual([["--", "Opencode", message]])
    expect(existsSync(marker)).toBe(false)
  })
})
