import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { History, type HistoryEntry } from "../history"

const dir = mkdtempSync(join(tmpdir(), "opencode-notify-history-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let count = 0
const newFile = () => join(dir, String(count++), "nested", "history.log")
const entry = (daysAgo: number, message: string): HistoryEntry => ({
  timestamp: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString(),
  event: "error",
  message,
  shown: true,
  response: "dismissed",
})
const open = (path: string, options = {}) =>
  new History({ enabled: true, path, retentionDays: 30, ...options }, () => {})
const read = (path: string) => readFileSync(path, "utf-8").split("\n").filter(Boolean)

describe("History", () => {
  test("appends one JSON line per entry, readable only by the user", () => {
    const file = newFile()
    const history = open(file)
    const entries = [entry(0, "one"), entry(0, "two\nlines")]
    entries.forEach((item) => history.record(item))
    expect(read(file).map((line) => JSON.parse(line))).toEqual(entries)
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  test("writes nothing when disabled", () => {
    const file = newFile()
    open(file, { enabled: false }).record(entry(0, "one"))
    expect(existsSync(file)).toBe(false)
  })

  test("deletes old entries at startup and keeps lines it cannot read", () => {
    const file = newFile()
    open(file, { retentionDays: 0 })
    writeFileSync(file, [JSON.stringify(entry(31, "old")), "not json", JSON.stringify(entry(29, "new")), ""].join("\n"))
    open(file)
    expect(read(file)).toEqual(["not json", expect.stringContaining("new")])
  })

  test("keeps everything when retentionDays is 0", () => {
    const file = newFile()
    open(file).record(entry(1000, "old"))
    open(file, { retentionDays: 0 })
    expect(read(file)).toHaveLength(1)
  })

  test("reports a file it cannot write instead of throwing", () => {
    const messages: string[] = []
    mkdirSync(join(dir, "directory"))
    const history = new History({ enabled: true, path: join(dir, "directory"), retentionDays: 0 }, (m) =>
      messages.push(m),
    )
    history.record(entry(0, "one"))
    expect(messages).toEqual([expect.stringContaining("Error writing history")])
  })
})
