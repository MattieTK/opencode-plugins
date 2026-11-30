/**
 * Least-recently-used memo for async results. Concurrent calls for the same key share one
 * promise, and rejected promises are evicted so failures are retried on the next call.
 */
export const createMemo = <Value>(maxEntries: number) => {
  const entries = new Map<string, Promise<Value>>()

  return (key: string, load: () => Promise<Value>): Promise<Value> => {
    const existing = entries.get(key)
    if (existing) {
      entries.delete(key)
      entries.set(key, existing)
      return existing
    }
    const pending = load()
    entries.set(key, pending)
    pending.catch(() => {
      if (entries.get(key) === pending) entries.delete(key)
    })
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
    return pending
  }
}
