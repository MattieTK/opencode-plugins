import { describe, expect, it } from "vitest"
import type { Assessment } from "./clef.ts"
import { atLeast, decide, MESSAGE_PREFIX } from "./decide.ts"
import { allCovered, matches } from "./pattern.ts"

const assessment = (risk: number): Assessment => ({
  risk,
  label: "High",
  category: "data_loss",
  categoryProbability: 0.9,
})

describe("decide", () => {
  const thresholds = { askThreshold: 0.5, denyThreshold: 0.9 }

  it("allows below the ask threshold", () => {
    expect(decide({ assessment: assessment(0.2), thresholds, approved: false })).toEqual({ effect: "allow" })
  })

  it("asks at or above the ask threshold, with an explanation", () => {
    const decision = decide({ assessment: assessment(0.5), thresholds, approved: false })
    expect(decision.effect).toBe("ask")
    expect(decision.message).toBe(
      `${MESSAGE_PREFIX} rated High risk – deletes or overwrites data that may not be recoverable (0.50 ≥ ask threshold 0.50).`,
    )
  })

  it("allows an ask-level action the user already approved", () => {
    expect(decide({ assessment: assessment(0.7), thresholds, approved: true }).effect).toBe("allow")
  })

  it("denies at the deny threshold even when previously approved", () => {
    const decision = decide({ assessment: assessment(0.95), thresholds, approved: true })
    expect(decision.effect).toBe("deny")
    expect(decision.message).toContain("deny threshold 0.90")
  })

  it("never denies when no deny threshold is set", () => {
    expect(decide({ assessment: assessment(1), thresholds: { askThreshold: 0.5 }, approved: false }).effect).toBe("ask")
  })
})

describe("atLeast", () => {
  it("returns the stricter effect", () => {
    expect(atLeast("allow", "ask")).toBe("ask")
    expect(atLeast("deny", "ask")).toBe("deny")
    expect(atLeast("ask", "allow")).toBe("ask")
  })
})

describe("matches", () => {
  it.each([
    ["git push *", "git push origin main", true],
    ["git push *", "git push", true],
    ["git push *", "git pull", false],
    ["*", "anything at all", true],
    ["rm -rf ?", "rm -rf a", true],
    ["rm -rf ?", "rm -rf ab", false],
    ["https://example.com/*", "https://example.com/a?b=(c)", true],
    ["a.b", "axb", false],
  ])("%s against %s is %s", (pattern, value, expected) => {
    expect(matches(pattern, value)).toBe(expected)
  })

  it("requires every resource to be covered", () => {
    expect(allCovered(["git push *"], ["git push", "rm -rf x"])).toBe(false)
    expect(allCovered(["git push *", "rm *"], ["git push", "rm -rf x"])).toBe(true)
    expect(allCovered(["*"], [])).toBe(false)
  })
})
