import { describe, expect, it } from "vitest"
import { parseClefMessage, pendingPermissions, selectActivePermission, severityFor } from "./banner.ts"
import type { Assessment } from "./clef.ts"
import { decide, unavailable } from "./decide.ts"

const assessment = (overrides: Partial<Assessment> = {}): Assessment => ({
  risk: 0.68,
  label: "High",
  category: "deploy",
  categoryProbability: 0.9,
  ...overrides,
})

describe("parseClefMessage", () => {
  it("parses a scored ask message with a category", () => {
    const decision = decide({
      assessment: assessment({ risk: 0.68, label: "High", category: "deploy" }),
      thresholds: { askThreshold: 0.4 },
      approved: false,
    })
    expect(parseClefMessage(decision.message)).toEqual({
      kind: "scored",
      label: "High",
      score: "0.68",
      threshold: "0.40",
      category: "publishes, releases or deploys software",
    })
  })

  it("parses a scored ask message when category is none", () => {
    const decision = decide({
      assessment: assessment({ risk: 0.45, label: "Moderate", category: "none" }),
      thresholds: { askThreshold: 0.4 },
      approved: false,
    })
    expect(parseClefMessage(decision.message)).toEqual({
      kind: "scored",
      label: "Moderate",
      score: "0.45",
      threshold: "0.40",
    })
  })

  it("parses fallback messages when Clef is unavailable", () => {
    const decision = unavailable("Clef timed out")
    expect(parseClefMessage(decision.message)).toEqual({
      kind: "fallback",
      detail: "could not assess this action (Clef timed out), so it needs your approval.",
    })
  })

  it("ignores missing or non-Clef messages", () => {
    expect(parseClefMessage(undefined)).toBeUndefined()
    expect(parseClefMessage("")).toBeUndefined()
    expect(parseClefMessage("Some other plugin message")).toBeUndefined()
    expect(parseClefMessage("Clef guard:")).toBeUndefined()
  })
})

describe("severityFor", () => {
  it.each([
    ["Critical", "error"],
    ["High", "error"],
    ["Moderate", "warning"],
    ["Low", "info"],
    ["None", "info"],
  ] as const)("maps %s to %s", (label, expected) => {
    expect(severityFor(label)).toBe(expected)
  })
})

describe("pendingPermissions", () => {
  const bySession: Record<string, { id: string; message?: string }[]> = {
    root: [{ id: "per_1", message: "Clef guard: rated High risk (0.70 ≥ ask threshold 0.40)." }],
    child: [{ id: "per_2", message: "Clef guard: rated Moderate risk (0.50 ≥ ask threshold 0.40)." }],
  }

  it("includes subagent requests when viewing a root session without duplicating the root", () => {
    const list = pendingPermissions("root", {
      hasParent: false,
      family: ["root", "child"],
      permissionsFor: (id) => bySession[id],
    })
    expect(list.map((item) => item.id)).toEqual(["per_1", "per_2"])
  })

  it("only returns the session's own requests when viewing a child session", () => {
    const list = pendingPermissions("child", {
      hasParent: true,
      family: ["root", "child"],
      permissionsFor: (id) => bySession[id],
    })
    expect(list.map((item) => item.id)).toEqual(["per_2"])
  })
})

describe("selectActivePermission", () => {
  const requests = [{ id: "per_1" }, { id: "per_2" }]

  it("returns undefined when no permissions are pending", () => {
    expect(selectActivePermission([])).toBeUndefined()
  })

  it("keeps the previously active request while it is still pending", () => {
    expect(selectActivePermission(requests, "per_2")?.id).toBe("per_2")
  })

  it("falls back to the first request when the previous one is gone", () => {
    expect(selectActivePermission(requests, "per_old")?.id).toBe("per_1")
    expect(selectActivePermission(requests)?.id).toBe("per_1")
  })
})
