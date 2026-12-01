import { describe, expect, it } from "vitest"
import {
  buildAverageIndicator,
  buildTrack,
  clampUnit,
  columnForValue,
  roundThreshold,
  stepThreshold,
  valueForPosition,
} from "./meter.ts"

describe("meter math", () => {
  it("clamps and rounds thresholds to two decimal places", () => {
    expect(clampUnit(-0.5)).toBe(0)
    expect(clampUnit(1.5)).toBe(1)
    expect(clampUnit(Number.NaN)).toBe(0)
    expect(roundThreshold(0.404)).toBe(0.4)
    expect(roundThreshold(0.406)).toBe(0.41)
    expect(stepThreshold(0.1, 0.2)).toBe(0.3)
    expect(stepThreshold(0.98, 0.05)).toBe(1)
    expect(stepThreshold(0.02, -0.05)).toBe(0)
  })

  it("maps positions along the 0–1 line and round-trips every column", () => {
    expect(valueForPosition(0, 21)).toBe(0)
    expect(valueForPosition(10, 21)).toBe(0.5)
    expect(valueForPosition(20, 21)).toBe(1)
    expect(valueForPosition(-5, 21)).toBe(0)
    expect(valueForPosition(99, 21)).toBe(1)

    for (const width of [10, 21, 26, 33]) {
      for (let col = 0; col < width; col++) {
        expect(columnForValue(valueForPosition(col, width), width)).toBe(col)
      }
    }
  })
})

describe("buildTrack", () => {
  it("renders filled, thumb, and empty segments spanning the exact width", () => {
    const segments = buildTrack({ askThreshold: 0.4, width: 21 })
    const joined = segments.map((segment) => segment.text).join("")
    expect(joined).toBe("━━━━━━━━◆────────────")
    expect(joined.length).toBe(21)
    expect(segments.map((segment) => segment.kind)).toEqual(["filled", "thumb", "empty"])
  })

  it("handles 0 and 1 endpoints cleanly", () => {
    expect(buildTrack({ askThreshold: 0, width: 5 })).toEqual([
      { kind: "thumb", text: "◆" },
      { kind: "empty", text: "────" },
    ])
    expect(buildTrack({ askThreshold: 1, width: 5 })).toEqual([
      { kind: "filled", text: "━━━━" },
      { kind: "thumb", text: "◆" },
    ])
  })

  it("marks denyThreshold when configured and lets the thumb take precedence on overlap", () => {
    const withDeny = buildTrack({ askThreshold: 0.4, denyThreshold: 0.85, width: 21 })
    expect(withDeny.map((segment) => segment.text).join("")).toBe("━━━━━━━━◆────────│───")
    expect(withDeny.map((segment) => segment.kind)).toEqual(["filled", "thumb", "empty", "deny", "empty"])

    const overlapping = buildTrack({ askThreshold: 0.5, denyThreshold: 0.5, width: 11 })
    expect(overlapping.map((segment) => segment.kind)).toEqual(["filled", "thumb", "empty"])
  })
})

describe("buildAverageIndicator", () => {
  it("stays unready until the session has reached the full window", () => {
    expect(buildAverageIndicator({ recentAverage: undefined, sampleCount: 0, windowSize: 10, width: 26 })).toEqual({
      ready: false,
      label: "Last 10 avg · 0/10",
    })
    expect(buildAverageIndicator({ recentAverage: 0.3, sampleCount: 9, windowSize: 10, width: 26 })).toEqual({
      ready: false,
      label: "Last 10 avg · 9/10",
    })
  })

  it("places the label after the pointer when there is room on the right", () => {
    const indicator = buildAverageIndicator({ recentAverage: 0.24, sampleCount: 10, windowSize: 10, width: 26 })
    expect(indicator).toEqual({
      ready: true,
      column: 6,
      leadingSpaces: 6,
      pointerAt: "start",
      label: "avg 0.24",
      average: 0.24,
    })
  })

  it("places the label before the pointer near the right edge without overflowing", () => {
    const indicator = buildAverageIndicator({ recentAverage: 0.88, sampleCount: 10, windowSize: 10, width: 26 })
    expect(indicator).toEqual({
      ready: true,
      column: 22,
      leadingSpaces: 13,
      pointerAt: "end",
      label: "avg 0.88",
      average: 0.88,
    })
    if (indicator.ready) {
      // leadingSpaces + label + space + pointer must end at exact column
      expect(indicator.leadingSpaces + indicator.label.length + 1).toBe(indicator.column)
    }
  })

  it("falls back to pointer-only on very narrow tracks", () => {
    const indicator = buildAverageIndicator({ recentAverage: 0.5, sampleCount: 10, windowSize: 10, width: 9 })
    expect(indicator).toEqual({
      ready: true,
      column: 4,
      leadingSpaces: 4,
      pointerAt: "only",
      label: "avg 0.50",
      average: 0.5,
    })
  })
})
