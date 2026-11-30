import { CATEGORIES, type Assessment } from "./clef.ts"
import type { Thresholds } from "./config.ts"

export type Effect = "allow" | "ask" | "deny"

export interface Decision {
  readonly effect: Effect
  readonly message?: string
}

/** Every message the plugin attaches starts with this, so replies to its prompts can be recognised. */
export const MESSAGE_PREFIX = "Clef guard:"

const fixed = (value: number) => value.toFixed(2)

const describe = (assessment: Assessment) =>
  assessment.category === "none"
    ? `rated ${assessment.label} risk`
    : `rated ${assessment.label} risk – ${CATEGORIES[assessment.category].toLowerCase()}`

export interface DecideInput {
  readonly assessment: Assessment
  readonly thresholds: Thresholds
  /** True when the user previously chose "Allow always" for a matching prompt from this plugin. */
  readonly approved: boolean
}

export const decide = ({ assessment, thresholds, approved }: DecideInput): Decision => {
  const { risk } = assessment
  if (thresholds.denyThreshold !== undefined && risk >= thresholds.denyThreshold) {
    return {
      effect: "deny",
      message: `${MESSAGE_PREFIX} blocked – ${describe(assessment)} (${fixed(risk)} ≥ deny threshold ${fixed(thresholds.denyThreshold)}). If this is intended, ask the user to do it themselves.`,
    }
  }
  if (risk >= thresholds.askThreshold && !approved) {
    return {
      effect: "ask",
      message: `${MESSAGE_PREFIX} ${describe(assessment)} (${fixed(risk)} ≥ ask threshold ${fixed(thresholds.askThreshold)}).`,
    }
  }
  return { effect: "allow" }
}

export const unavailable = (reason: string): Decision => ({
  effect: "ask",
  message: `${MESSAGE_PREFIX} could not assess this action (${reason}), so it needs your approval.`,
})

const RANK: Readonly<Record<Effect, number>> = { allow: 0, ask: 1, deny: 2 }

/** Returns the stricter of two effects. */
export const atLeast = (effect: Effect, floor: Effect): Effect => (RANK[effect] >= RANK[floor] ? effect : floor)
