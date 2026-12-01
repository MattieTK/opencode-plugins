import { describe, expect, it, vi } from "vitest"
import { parseSessionSnapshot, type SessionSnapshot } from "./rpc.ts"
import { AVERAGE_WINDOW_SIZE, createSessionState } from "./session-state.ts"

describe("createSessionState", () => {
  it("starts from configured defaults with no rolling average", async () => {
    const state = createSessionState({
      defaultAskThreshold: 0.4,
      denyThreshold: 0.85,
      configured: true,
    })

    expect(await state.getSnapshot("ses_1")).toEqual({
      sessionID: "ses_1",
      askThreshold: 0.4,
      defaultAskThreshold: 0.4,
      denyThreshold: 0.85,
      overridden: false,
      sampleCount: 0,
      windowSize: AVERAGE_WINDOW_SIZE,
      configured: true,
    })
    expect(await state.resolveAskThreshold("ses_1")).toBeUndefined()
  })

  it("sets and resets per-session ask thresholds and emits updates", async () => {
    const updates: SessionSnapshot[][] = []
    const state = createSessionState({
      defaultAskThreshold: 0.4,
      configured: true,
      onUpdate: (snapshots) => updates.push([...snapshots]),
    })

    const set = await state.setAskThreshold("ses_1", 0.654)
    expect(set.askThreshold).toBe(0.65)
    expect(set.overridden).toBe(true)
    expect(await state.resolveAskThreshold("ses_1")).toBe(0.65)
    expect(await state.resolveAskThreshold("ses_other")).toBeUndefined()

    const reset = await state.resetAskThreshold("ses_1")
    expect(reset.askThreshold).toBe(0.4)
    expect(reset.overridden).toBe(false)
    expect(await state.resolveAskThreshold("ses_1")).toBeUndefined()

    expect(updates).toHaveLength(2)
    expect(updates[0]?.[0]?.askThreshold).toBe(0.65)
    expect(updates[1]?.[0]?.askThreshold).toBe(0.4)
  })

  it("propagates root threshold overrides to subagents and supports child-specific overrides", async () => {
    const updates: SessionSnapshot[][] = []
    const lookupParent = vi.fn(async (id: string) => (id === "ses_child" ? "ses_root" : undefined))
    const state = createSessionState({
      defaultAskThreshold: 0.4,
      configured: true,
      lookupParent,
      onUpdate: (snapshots) => updates.push([...snapshots]),
    })

    await state.setAskThreshold("ses_root", 0.7)
    expect(await state.resolveAskThreshold("ses_child")).toBe(0.7)
    expect(lookupParent).toHaveBeenCalledTimes(2)

    const childSnap = await state.getSnapshot("ses_child")
    expect(childSnap.askThreshold).toBe(0.7)
    expect(childSnap.overridden).toBe(false)

    // Updating root pushes updates to inheriting children.
    updates.length = 0
    await state.setAskThreshold("ses_root", 0.55)
    expect(updates[0]?.map((s) => [s.sessionID, s.askThreshold])).toEqual([
      ["ses_root", 0.55],
      ["ses_child", 0.55],
    ])

    // A child override isolates it from future root updates until reset.
    await state.setAskThreshold("ses_child", 0.25)
    expect(await state.resolveAskThreshold("ses_child")).toBe(0.25)
    expect(await state.resolveAskThreshold("ses_root")).toBe(0.55)

    updates.length = 0
    await state.setAskThreshold("ses_root", 0.8)
    expect(updates[0]?.map((s) => s.sessionID)).toEqual(["ses_root"])

    const afterReset = await state.resetAskThreshold("ses_child")
    expect(afterReset.askThreshold).toBe(0.8)
    expect(afterReset.overridden).toBe(false)
  })

  it("computes the rolling average only once the session has 10 judged actions", async () => {
    const state = createSessionState({
      defaultAskThreshold: 0.4,
      configured: true,
    })

    for (let i = 0; i < 9; i++) {
      await state.recordScore("ses_1", 0.2)
    }

    const beforeTen = await state.getSnapshot("ses_1")
    expect(beforeTen.sampleCount).toBe(9)
    expect(beforeTen.recentAverage).toBeUndefined()

    await state.recordScore("ses_1", 0.4)
    const atTen = await state.getSnapshot("ses_1")
    expect(atTen.sampleCount).toBe(10)
    expect(atTen.recentAverage).toBeCloseTo(0.22, 6)

    // 11th score pushes out the first 0.2 and keeps window at 10.
    await state.recordScore("ses_1", 0.8)
    const atEleven = await state.getSnapshot("ses_1")
    expect(atEleven.sampleCount).toBe(10)
    expect(atEleven.recentAverage).toBeCloseTo(0.28, 6)
  })

  it("rolls subagent scores up into the root session's rolling window", async () => {
    const state = createSessionState({
      defaultAskThreshold: 0.4,
      configured: true,
      windowSize: 4,
    })
    state.setParent("ses_child", "ses_root")

    await state.recordScore("ses_root", 0.2)
    await state.recordScore("ses_root", 0.2)
    await state.recordScore("ses_child", 0.6)
    await state.recordScore("ses_child", 0.6)

    const root = await state.getSnapshot("ses_root")
    expect(root.sampleCount).toBe(4)
    expect(root.recentAverage).toBeCloseTo(0.4, 6)

    const child = await state.getSnapshot("ses_child")
    expect(child.sampleCount).toBe(2)
    expect(child.recentAverage).toBeUndefined()
  })

  it("cleans up deleted sessions and ignores lookup errors", async () => {
    const state = createSessionState({
      defaultAskThreshold: 0.4,
      configured: true,
      lookupParent: async () => {
        throw new Error("not found")
      },
    })

    await state.setAskThreshold("ses_1", 0.75)
    await state.recordScore("ses_1", 0.5)
    state.deleteSession("ses_1")

    const afterDelete = await state.getSnapshot("ses_1")
    expect(afterDelete.askThreshold).toBe(0.4)
    expect(afterDelete.overridden).toBe(false)
    expect(afterDelete.sampleCount).toBe(0)
  })
})

describe("parseSessionSnapshot", () => {
  it("accepts valid snapshots with or without optional fields", () => {
    const minimal = {
      sessionID: "ses_1",
      askThreshold: 0.4,
      defaultAskThreshold: 0.4,
      overridden: false,
      sampleCount: 3,
      windowSize: 10,
      configured: true,
    }
    expect(parseSessionSnapshot(minimal)).toEqual(minimal)

    const full = { ...minimal, denyThreshold: 0.85, recentAverage: 0.31, sampleCount: 10 }
    expect(parseSessionSnapshot(full)).toEqual(full)
  })

  it("rejects malformed values", () => {
    expect(parseSessionSnapshot(null)).toBeUndefined()
    expect(parseSessionSnapshot({})).toBeUndefined()
    expect(parseSessionSnapshot({ sessionID: "", askThreshold: 0.4 })).toBeUndefined()
    expect(
      parseSessionSnapshot({
        sessionID: "ses_1",
        askThreshold: Number.NaN,
        defaultAskThreshold: 0.4,
        overridden: false,
        sampleCount: 0,
        windowSize: 10,
        configured: true,
      }),
    ).toBeUndefined()
  })
})
