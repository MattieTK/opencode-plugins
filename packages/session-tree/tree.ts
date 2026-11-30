import type { SessionInfo, TokenUsageInfo } from "@opencode/client"

export type Row = {
  readonly session: SessionInfo
  readonly depth: number
  readonly prefix: string
}

export const totalTokens = (tokens: TokenUsageInfo | undefined) => (tokens ? tokens.input + tokens.output : 0)

export const formatTokens = (count: number) => {
  if (count < 1_000) return String(count)
  if (count < 1_000_000) return `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}k`
  return `${(count / 1_000_000).toFixed(count < 10_000_000 ? 2 : 1)}M`
}

export const formatCost = (cost: number) => `$${cost.toFixed(2)}`

export const sessionLabel = (session: SessionInfo) => session.title?.trim() || session.agent || session.id.slice(-8)

// Follows parent links through the sessions known so far. Ancestors that have not been
// fetched yet end the walk early, so the result settles once loading completes.
export const findRoot = (sessions: Readonly<Record<string, SessionInfo>>, sessionID: string) => {
  const seen = new Set<string>()
  let current = sessionID
  while (!seen.has(current)) {
    seen.add(current)
    const parentID = sessions[current]?.parentID
    if (!parentID || !sessions[parentID]) return current
    current = parentID
  }
  return current
}

const childrenIndex = (sessions: Readonly<Record<string, SessionInfo>>) => {
  const index = new Map<string, SessionInfo[]>()
  for (const session of Object.values(sessions)) {
    if (!session.parentID || session.time.archived) continue
    index.set(session.parentID, [...(index.get(session.parentID) ?? []), session])
  }
  for (const children of index.values()) children.sort((a, b) => a.time.created - b.time.created)
  return index
}

// Depth-first rows with box-drawing prefixes. `trail` records, for each ancestor level,
// whether that ancestor was the last child, which decides between "│  " and "   ".
export const buildRows = (sessions: Readonly<Record<string, SessionInfo>>, rootID: string): Row[] => {
  const root = sessions[rootID]
  if (!root) return []
  const index = childrenIndex(sessions)
  const rows: Row[] = [{ session: root, depth: 0, prefix: "" }]
  const visit = (parentID: string, trail: readonly boolean[], seen: ReadonlySet<string>) => {
    const children = (index.get(parentID) ?? []).filter((child) => !seen.has(child.id))
    children.forEach((child, position) => {
      const last = position === children.length - 1
      const prefix = trail.map((ancestorLast) => (ancestorLast ? "   " : "│  ")).join("") + (last ? "└─ " : "├─ ")
      rows.push({ session: child, depth: trail.length + 1, prefix })
      visit(child.id, [...trail, last], new Set([...seen, child.id]))
    })
  }
  visit(rootID, [], new Set([rootID]))
  return rows
}

export const summarise = (rows: readonly Row[]) =>
  rows.reduce(
    (total, row) => ({
      cost: total.cost + row.session.cost,
      tokens: total.tokens + totalTokens(row.session.tokens),
    }),
    { cost: 0, tokens: 0 },
  )
