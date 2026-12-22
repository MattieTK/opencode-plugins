import { describe, expect, it, vi } from "vitest"
import plugin from "./tui"

const commands = [
  { id: "session.aside", slash: { name: "btw", aliases: ["aside"], arguments: true } },
  { id: "session.new", slash: { name: "new" } },
  { id: "prompt.queue" },
]

/** Press Return in the main prompt while a session is running. */
const pressReturn = (plainText: string, status = "running") => {
  const dispatch = vi.fn()
  let layer: any
  const context: any = {
    ui: { router: { current: () => ({ type: "session", sessionID: "ses_1" }) }, slot: () => {} },
    data: { session: { status: () => status } },
    renderer: { currentFocusedRenderable: { traits: { owner: "opencode", role: "prompt" }, plainText } },
    keymap: { layer: (create: () => unknown) => (layer = create()), commands: () => commands, dispatch },
  }
  void plugin.setup(context)
  const handled = layer.commands.find((command: any) => command.bind === "return").run()
  return handled === false && dispatch.mock.calls.length === 0 ? "built-in" : dispatch.mock.calls.flat().join()
}

describe("Return while the agent is running", () => {
  it.each(["/btw side question", "/btw", "/btw\nside question", "/aside side question"])(
    "leaves %j to OpenCode, which runs it straight away",
    (text) => expect(pressReturn(text)).toBe("built-in"),
  )

  it.each([
    ["ordinary text", "hello there"],
    ["a file path", "/tmp/notes.txt summarise this"],
    ["a custom command", "/greet bob"],
    ["a command that takes no arguments", "/new"],
    ["a longer name", "/btwx side question"],
    ["a slash after a space", " /btw side question"],
  ])("queues %s", (_, text) => expect(pressReturn(text)).toBe("prompt.queue"))
})

it("leaves Return alone when the session is idle", () => {
  expect(pressReturn("hello there", "idle")).toBe("built-in")
})
