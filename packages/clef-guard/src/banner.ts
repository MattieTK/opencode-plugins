import type { RiskLabel } from "./clef.ts"
import { MESSAGE_PREFIX } from "./decide.ts"

export type Severity = "error" | "warning" | "info"

export type ClefNotice =
  | {
      readonly kind: "scored"
      readonly label: RiskLabel
      readonly score: string
      readonly threshold: string
      readonly category?: string
    }
  | {
      readonly kind: "fallback"
      readonly detail: string
    }

const SCORED_PATTERN =
  /^Clef guard: rated (None|Low|Moderate|High|Critical) risk(?: – (.+))? \(([0-9.]+) ≥ ask threshold ([0-9.]+)\)\.$/

export const parseClefMessage = (message: string | undefined): ClefNotice | undefined => {
  if (!message || !message.startsWith(MESSAGE_PREFIX)) return undefined
  const scored = SCORED_PATTERN.exec(message)
  if (scored) {
    const [, label, category, score, threshold] = scored
    if (label && score && threshold) {
      return {
        kind: "scored",
        label: label as RiskLabel,
        score,
        threshold,
        ...(category ? { category } : {}),
      }
    }
  }
  const detail = message.slice(MESSAGE_PREFIX.length).trim()
  return detail ? { kind: "fallback", detail } : undefined
}

export const severityFor = (label: RiskLabel): Severity => {
  switch (label) {
    case "Critical":
    case "High":
      return "error"
    case "Moderate":
      return "warning"
    case "Low":
    case "None":
      return "info"
  }
}

export interface PermissionRequestLike {
  readonly id: string
  readonly message?: string
}

export interface PermissionSource {
  readonly hasParent: boolean
  readonly family: readonly string[]
  readonly permissionsFor: (sessionID: string) => readonly PermissionRequestLike[] | undefined
}

/**
 * Mirrors OpenCode's TUI permission aggregation: a root session surfaces pending requests from its
 * subagent family, whereas a child session only shows its own requests.
 */
export const pendingPermissions = (sessionID: string, source: PermissionSource): PermissionRequestLike[] => {
  const ids = source.hasParent ? [sessionID] : [sessionID, ...source.family.filter((id) => id !== sessionID)]
  return ids.flatMap((id) => source.permissionsFor(id) ?? [])
}

/**
 * Keeps the banner aligned with OpenCode's active permission prompt: stays on the previously shown
 * request while it remains pending, otherwise falls back to the first pending request.
 */
export const selectActivePermission = (
  requests: readonly PermissionRequestLike[],
  previousID?: string,
): PermissionRequestLike | undefined => {
  if (requests.length === 0) return undefined
  if (previousID) {
    const existing = requests.find((request) => request.id === previousID)
    if (existing) return existing
  }
  return requests[0]
}
