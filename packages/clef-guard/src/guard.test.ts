import { describe, expect, it, vi } from "vitest"
import { createApprovalStore } from "./approvals.ts"
import type { Assessment } from "./clef.ts"
import { parseConfig } from "./config.ts"
import { MESSAGE_PREFIX } from "./decide.ts"
import { createGuard, watchApprovals, type Evaluation, type PermissionEvent } from "./guard.ts"
import { createSessionState } from "./session-state.ts"

const env = { CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "token" }

const memoryStorage = () => {
  const data = new Map<string, unknown>()
  return {
    data,
    get: async (key: string) => data.get(key),
    set: async (key: string, value: string[]) => void data.set(key, value),
  }
}

const assessment = (risk: number): Assessment => ({
  risk,
  label: "Moderate",
  category: "network",
  categoryProbability: 1,
})

const setup = (options: Record<string, unknown> = {}, risk = 0.1, environment: Record<string, string> = env) => {
  const approvals = createApprovalStore(memoryStorage(), "project")
  const classify = vi.fn(async () => assessment(risk))
  const onError = vi.fn()
  const guard = createGuard({
    config: parseConfig(options, environment),
    directory: "/work",
    approvals,
    classify,
    onError,
  })
  return { guard, classify, approvals, onError }
}

const evaluation = (overrides: Partial<Evaluation> = {}): Evaluation => ({
  action: "shell",
  resources: ["git push"],
  effect: "ask",
  ...overrides,
})

describe("createGuard", () => {
  it("overrides a configured ask with allow when risk is below the threshold", async () => {
    const { guard } = setup({}, 0.1)
    const event = evaluation({ effect: "ask" })
    await guard(event)
    expect(event.effect).toBe("allow")
    expect(event.message).toBeUndefined()
  })

  it("escalates a configured allow to ask above the threshold", async () => {
    const { guard } = setup({}, 0.6)
    const event = evaluation({ effect: "allow" })
    await guard(event)
    expect(event.effect).toBe("ask")
    expect(event.message?.startsWith(MESSAGE_PREFIX)).toBe(true)
  })

  it("denies above the deny threshold", async () => {
    const { guard } = setup({ denyThreshold: 0.8 }, 0.85)
    const event = evaluation({ effect: "allow" })
    await guard(event)
    expect(event.effect).toBe("deny")
  })

  it("ignores actions it is not configured to judge", async () => {
    const { guard, classify } = setup({}, 0.9)
    const event = evaluation({ action: "read", effect: "allow" })
    await guard(event)
    expect(event.effect).toBe("allow")
    expect(classify).not.toHaveBeenCalled()
  })

  it("keeps OpenCode's ask for commands its scanner could not analyse", async () => {
    const { guard } = setup({}, 0.1)
    const event = evaluation({ action: "external_directory", resources: ["*"], effect: "ask" })
    await guard(event)
    expect(event.effect).toBe("ask")
  })

  it("caches assessments for identical requests", async () => {
    const { guard, classify } = setup({}, 0.1)
    await Promise.all([guard(evaluation()), guard(evaluation()), guard(evaluation())])
    expect(classify).toHaveBeenCalledTimes(1)
  })

  it("falls back to ask when Clef fails, and retries next time", async () => {
    const { guard, classify, onError } = setup({}, 0.1)
    classify.mockRejectedValueOnce(Object.assign(new Error("slow"), { name: "TimeoutError" }))
    const first = evaluation({ effect: "allow" })
    await guard(first)
    expect(first.effect).toBe("ask")
    expect(first.message).toContain("Clef timed out")
    expect(onError).toHaveBeenCalledOnce()

    const second = evaluation({ effect: "ask" })
    await guard(second)
    expect(second.effect).toBe("allow")
  })

  it("falls back to ask when credentials are missing", async () => {
    const { guard, classify } = setup({}, 0.1, {})
    const event = evaluation({ effect: "allow" })
    await guard(event)
    expect(event.effect).toBe("ask")
    expect(event.message).toContain("CLOUDFLARE_API_TOKEN")
    expect(classify).not.toHaveBeenCalled()
  })

  it("falls back to ask for the default actions when options are invalid", async () => {
    const { guard } = setup({ askThreshold: 7 }, 0.1)
    const event = evaluation({ effect: "allow" })
    await guard(event)
    expect(event.effect).toBe("ask")
    expect(event.message).toContain("invalid plugin options")
  })

  it("allows ask-level actions the user approved with Allow always", async () => {
    const { guard, approvals } = setup({}, 0.6)
    await approvals.approve("shell", ["git push *"])
    const event = evaluation({ effect: "allow", resources: ["git push origin main"] })
    await guard(event)
    expect(event.effect).toBe("allow")
  })

  it("applies session askThreshold overrides immediately, including for cached assessments", async () => {
    const config = parseConfig({ askThreshold: 0.4, denyThreshold: 0.85 }, env)
    const approvals = createApprovalStore(memoryStorage(), "project")
    const sessionState = createSessionState({
      defaultAskThreshold: 0.4,
      denyThreshold: 0.85,
      configured: true,
    })
    sessionState.setParent("ses_child", "ses_root")
    const classify = vi.fn(async () => assessment(0.55))
    const guard = createGuard({ config, directory: "/work", approvals, sessionState, classify })

    // Default threshold 0.40 asks for 0.55.
    const first = evaluation({ sessionID: "ses_root", effect: "allow" })
    await guard(first)
    expect(first.effect).toBe("ask")

    // Raising the root session threshold to 0.70 allows the same cached command for both root and subagent.
    await sessionState.setAskThreshold("ses_root", 0.7)
    const second = evaluation({ sessionID: "ses_root", effect: "ask" })
    await guard(second)
    expect(second.effect).toBe("allow")

    const child = evaluation({ sessionID: "ses_child", effect: "ask" })
    await guard(child)
    expect(child.effect).toBe("allow")
    expect(classify).toHaveBeenCalledTimes(1)

    // Each judged evaluation in the session family is recorded toward the rolling window.
    const snap = await sessionState.getSnapshot("ses_root")
    expect(snap.sampleCount).toBe(3)

    // Raising askThreshold above denyThreshold still enforces denyThreshold.
    classify.mockResolvedValueOnce(assessment(0.9))
    await sessionState.setAskThreshold("ses_root", 0.95)
    const denied = evaluation({ sessionID: "ses_root", resources: ["rm -rf /"], effect: "allow" })
    await guard(denied)
    expect(denied.effect).toBe("deny")
  })
})

async function* from(events: PermissionEvent[]) {
  yield* events
}

describe("watchApprovals", () => {
  const asked = (id: string, message: string, directory = "/work/pkg"): PermissionEvent => ({
    type: "permission.asked",
    location: { directory },
    data: { id, action: "shell", resources: ["git push origin main"], save: ["git push *"], message },
  })
  const replied = (requestID: string, reply: "once" | "always" | "reject"): PermissionEvent => ({
    type: "permission.replied",
    data: { requestID, reply },
  })

  it("stores the proposed patterns when the user allows a plugin prompt always", async () => {
    const storage = memoryStorage()
    const approvals = createApprovalStore(storage, "project")
    await watchApprovals(
      from([
        asked("1", `${MESSAGE_PREFIX} rated High risk`),
        replied("1", "always"),
        asked("2", "Some other prompt"),
        replied("2", "always"),
        asked("3", `${MESSAGE_PREFIX} rated High risk`, "/elsewhere"),
        replied("3", "always"),
        asked("4", `${MESSAGE_PREFIX} rated High risk`),
        replied("4", "once"),
      ]),
      approvals,
      "/work",
    )
    expect(storage.data.get("approvals/project/shell")).toEqual(["git push *"])
    expect(await approvals.isApproved("shell", ["git push"])).toBe(true)
  })
})
