import { clampUnit, roundThreshold } from "./meter.ts"
import type { SessionSnapshot } from "./rpc.ts"

export const AVERAGE_WINDOW_SIZE = 10

export interface SessionStateOptions {
  readonly defaultAskThreshold: number
  readonly denyThreshold?: number
  readonly configured: boolean
  readonly windowSize?: number
  readonly lookupParent?: (sessionID: string) => Promise<string | undefined>
  readonly onUpdate?: (snapshots: readonly SessionSnapshot[]) => void
}

export interface SessionState {
  readonly setParent: (sessionID: string, parentID: string | undefined) => void
  readonly resolveAskThreshold: (sessionID: string) => Promise<number | undefined>
  readonly recordScore: (sessionID: string, risk: number) => Promise<SessionSnapshot[]>
  readonly getSnapshot: (sessionID: string) => Promise<SessionSnapshot>
  readonly setAskThreshold: (sessionID: string, askThreshold: number) => Promise<SessionSnapshot>
  readonly resetAskThreshold: (sessionID: string) => Promise<SessionSnapshot>
  readonly deleteSession: (sessionID: string) => void
}

export const createSessionState = ({
  defaultAskThreshold,
  denyThreshold,
  configured,
  windowSize = AVERAGE_WINDOW_SIZE,
  lookupParent,
  onUpdate,
}: SessionStateOptions): SessionState => {
  const overrides = new Map<string, number>()
  const scores = new Map<string, number[]>()
  /** `null` marks a known root session so we do not re-fetch its parent. */
  const parents = new Map<string, string | null>()
  const children = new Map<string, Set<string>>()

  const linkParent = (sessionID: string, parentID: string | undefined) => {
    const previous = parents.get(sessionID)
    if (previous && previous !== parentID) {
      children.get(previous)?.delete(sessionID)
    }
    const normalized = parentID && parentID !== sessionID ? parentID : null
    parents.set(sessionID, normalized)
    if (normalized) {
      let siblings = children.get(normalized)
      if (!siblings) {
        siblings = new Set()
        children.set(normalized, siblings)
      }
      siblings.add(sessionID)
    }
  }

  const ensureAncestors = async (sessionID: string): Promise<string[]> => {
    const chain: string[] = []
    const seen = new Set<string>()
    let current: string | undefined = sessionID

    while (current && !seen.has(current)) {
      seen.add(current)
      chain.push(current)

      if (!parents.has(current)) {
        if (lookupParent) {
          let parentID: string | undefined
          try {
            parentID = await lookupParent(current)
          } catch {
            parentID = undefined
          }
          linkParent(current, parentID)
        } else {
          linkParent(current, undefined)
        }
      }

      const next = parents.get(current)
      current = next ?? undefined
    }

    return chain
  }

  const ancestorsSync = (sessionID: string): string[] => {
    const chain: string[] = []
    const seen = new Set<string>()
    let current: string | undefined = sessionID
    while (current && !seen.has(current)) {
      seen.add(current)
      chain.push(current)
      current = parents.get(current) ?? undefined
    }
    return chain
  }

  const effectiveOverride = (chain: readonly string[]): number | undefined => {
    for (const id of chain) {
      const value = overrides.get(id)
      if (value !== undefined) return value
    }
    return undefined
  }

  const snapshotFromChain = (sessionID: string, chain: readonly string[]): SessionSnapshot => {
    const override = effectiveOverride(chain)
    const history = scores.get(sessionID) ?? []
    const sampleCount = history.length
    const recentAverage =
      sampleCount >= windowSize ? history.reduce((total, score) => total + score, 0) / sampleCount : undefined

    return {
      sessionID,
      askThreshold: override ?? defaultAskThreshold,
      defaultAskThreshold,
      ...(denyThreshold !== undefined ? { denyThreshold } : {}),
      overridden: overrides.has(sessionID),
      sampleCount,
      windowSize,
      ...(recentAverage !== undefined ? { recentAverage } : {}),
      configured,
    }
  }

  /** Collects `sessionID` and known descendants whose effective threshold inherits from it. */
  const inheritingTargets = (sessionID: string): string[] => {
    const targets: string[] = [sessionID]
    const visited = new Set<string>([sessionID])
    const queue = [...(children.get(sessionID) ?? [])]

    while (queue.length > 0) {
      const next = queue.shift()!
      if (visited.has(next)) continue
      visited.add(next)
      if (overrides.has(next)) continue
      targets.push(next)
      for (const child of children.get(next) ?? []) queue.push(child)
    }

    return targets
  }

  const emit = (snapshots: readonly SessionSnapshot[]) => {
    if (snapshots.length > 0) onUpdate?.(snapshots)
  }

  return {
    setParent: linkParent,

    resolveAskThreshold: async (sessionID) => {
      const chain = await ensureAncestors(sessionID)
      return effectiveOverride(chain)
    },

    recordScore: async (sessionID, risk) => {
      const chain = await ensureAncestors(sessionID)
      const clamped = clampUnit(risk)
      const updated: SessionSnapshot[] = []

      for (const id of chain) {
        const list = scores.get(id) ?? []
        list.push(clamped)
        if (list.length > windowSize) list.splice(0, list.length - windowSize)
        scores.set(id, list)
        updated.push(snapshotFromChain(id, ancestorsSync(id)))
      }

      emit(updated)
      return updated
    },

    getSnapshot: async (sessionID) => {
      const chain = await ensureAncestors(sessionID)
      return snapshotFromChain(sessionID, chain)
    },

    setAskThreshold: async (sessionID, askThreshold) => {
      const chain = await ensureAncestors(sessionID)
      overrides.set(sessionID, roundThreshold(askThreshold))
      const targets = inheritingTargets(sessionID)
      const snapshots = targets.map((id) => snapshotFromChain(id, id === sessionID ? chain : ancestorsSync(id)))
      emit(snapshots)
      return snapshots[0]!
    },

    resetAskThreshold: async (sessionID) => {
      const chain = await ensureAncestors(sessionID)
      overrides.delete(sessionID)
      const targets = inheritingTargets(sessionID)
      const snapshots = targets.map((id) => snapshotFromChain(id, id === sessionID ? chain : ancestorsSync(id)))
      emit(snapshots)
      return snapshots[0]!
    },

    deleteSession: (sessionID) => {
      overrides.delete(sessionID)
      scores.delete(sessionID)
      const parentID = parents.get(sessionID)
      if (parentID) children.get(parentID)?.delete(sessionID)
      parents.delete(sessionID)
      children.delete(sessionID)
    },
  }
}
