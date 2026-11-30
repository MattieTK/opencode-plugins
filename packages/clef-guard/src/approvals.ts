import { allCovered } from "./pattern.ts"

type Json = unknown

/** The subset of the plugin's `ctx.storage` this module needs. */
export interface KeyValueStore {
  readonly get: (key: string) => Promise<Json | undefined>
  readonly set: (key: string, value: string[]) => Promise<void>
}

export interface ApprovalStore {
  readonly isApproved: (action: string, resources: ReadonlyArray<string>) => Promise<boolean>
  readonly approve: (action: string, patterns: ReadonlyArray<string>) => Promise<void>
}

const asStrings = (value: Json | undefined): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []

/**
 * Remembers "Allow always" replies to prompts this plugin raised, scoped to a project like
 * OpenCode's own saved approvals. OpenCode's saved rule turns the next check into `allow`, but
 * the evaluate hook still runs, so without this the same command would be escalated again.
 */
export const createApprovalStore = (storage: KeyValueStore, projectID: string): ApprovalStore => {
  const memory = new Map<string, Promise<string[]>>()
  const key = (action: string) => `approvals/${projectID}/${action}`

  const load = (action: string) => {
    const cached = memory.get(action)
    if (cached) return cached
    const loaded = storage.get(key(action)).then(asStrings, () => [])
    memory.set(action, loaded)
    return loaded
  }

  return {
    isApproved: async (action, resources) => allCovered(await load(action), resources),
    approve: async (action, patterns) => {
      if (patterns.length === 0) return
      const next = [...new Set([...(await load(action)), ...patterns])]
      memory.set(action, Promise.resolve(next))
      await storage.set(key(action), next)
    },
  }
}
