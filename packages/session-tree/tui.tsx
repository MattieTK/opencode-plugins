/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { SessionInfo } from "@opencode/client"
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { buildRows, findRoot, formatCost, formatTokens, sessionLabel, summarise, totalTokens, type Row } from "./tree"

type TreeState = {
  sessions: Record<string, SessionInfo>
  running: Record<string, boolean>
}

type Tree = ReturnType<typeof createTree>

const REFRESH_DELAY_MS = 250
const PAGE_SIZE = 100

function createTree(context: Context) {
  const [state, update] = context.storage.memory<TreeState>("session-tree", {
    initial: { sessions: {}, running: {} },
  })
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const put = (sessions: readonly SessionInfo[]) =>
    update((draft) => {
      for (const session of sessions) draft.sessions[session.id] = session
    })

  const fetchSession = async (sessionID: string) => {
    try {
      return await context.client.session.get({ sessionID })
    } catch {
      return undefined
    }
  }

  const fetchChildren = async (parentID: string) => {
    const children: SessionInfo[] = []
    let cursor: string | undefined
    do {
      const page = await context.client.session.list({ parentID, limit: PAGE_SIZE, cursor })
      children.push(...page.data)
      cursor = page.data.length > 0 ? (page.cursor.next ?? undefined) : undefined
    } while (cursor)
    return children
  }

  const loadDescendants = async (parentIDs: readonly string[]): Promise<void> => {
    if (parentIDs.length === 0) return
    const levels = await Promise.all(parentIDs.map((id) => fetchChildren(id).catch(() => [])))
    const children = levels.flat()
    put(children)
    await loadDescendants(children.map((child) => child.id))
  }

  const loadAncestors = async (session: SessionInfo): Promise<SessionInfo> => {
    if (!session.parentID) return session
    const parent = state.sessions[session.parentID] ?? (await fetchSession(session.parentID))
    if (!parent) return session
    put([parent])
    return loadAncestors(parent)
  }

  const loadRunning = async () => {
    const active = await context.client.session.active().catch(() => ({}))
    update((draft) => {
      draft.running = Object.fromEntries(Object.keys(active).map((id) => [id, true]))
    })
  }

  const load = async (sessionID: string) => {
    const session = await fetchSession(sessionID)
    if (!session) return
    put([session])
    const root = await loadAncestors(session)
    await Promise.all([loadDescendants([root.id]), loadRunning()])
  }

  // Usage events arrive once per model step and in bursts across parallel subagents.
  // Re-reading the session gives the authoritative totals without depending on whether
  // an event carries a delta or a running total.
  const refresh = (sessionID: string) => {
    clearTimeout(timers.get(sessionID))
    timers.set(
      sessionID,
      setTimeout(async () => {
        timers.delete(sessionID)
        const session = await fetchSession(sessionID)
        if (session) put([session])
      }, REFRESH_DELAY_MS),
    )
  }

  const tracked = (sessionID: string) => sessionID in state.sessions

  const setRunning = (sessionID: string, running: boolean) =>
    update((draft) => {
      if (running) draft.running[sessionID] = true
      else delete draft.running[sessionID]
    })

  const stop = context.data.listen(({ details: event }) => {
    switch (event.type) {
      case "session.created":
        if (event.data.parentID && tracked(event.data.parentID)) refresh(event.data.sessionID)
        return
      case "session.execution.started":
        if (tracked(event.data.sessionID)) setRunning(event.data.sessionID, true)
        return
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        if (!tracked(event.data.sessionID)) return
        setRunning(event.data.sessionID, false)
        refresh(event.data.sessionID)
        return
      case "session.usage.updated":
      case "session.step.ended":
      case "session.renamed":
      case "session.archived":
      case "session.unarchived":
        if (tracked(event.data.sessionID)) refresh(event.data.sessionID)
        return
      case "session.deleted":
        if (!tracked(event.data.sessionID)) return
        update((draft) => {
          delete draft.sessions[event.data.sessionID]
          delete draft.running[event.data.sessionID]
        })
        return
    }
  })

  const dispose = () => {
    stop()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }

  return { state, load, dispose }
}

function SessionTree(props: { tree: Tree; sessionID: string }) {
  const context = usePlugin()

  createEffect(
    on(
      () => props.sessionID,
      (sessionID) => void props.tree.load(sessionID),
    ),
  )

  const rootID = createMemo(() => findRoot(props.tree.state.sessions, props.sessionID))
  const rows = createMemo(() => buildRows(props.tree.state.sessions, rootID()))
  const total = createMemo(() => summarise(rows()))

  return (
    <Show when={rows().length > 0}>
      <box flexDirection="column" flexShrink={0} marginBottom={1}>
        <box flexDirection="row" gap={1} width="100%">
          <text fg={context.theme.text.base} flexGrow={1}>
            <b>Sessions</b>
          </text>
          <text fg={context.theme.text.muted} flexShrink={0}>
            {formatTokens(total().tokens)} · {formatCost(total().cost)}
          </text>
        </box>
        <For each={rows()}>
          {(row) => (
            <TreeRow
              row={row}
              active={row.session.id === props.sessionID}
              running={props.tree.state.running[row.session.id] === true}
            />
          )}
        </For>
      </box>
    </Show>
  )
}

function TreeRow(props: { row: Row; active: boolean; running: boolean }) {
  const context = usePlugin()
  const [hovered, setHovered] = createSignal(false)
  const theme = () => context.theme

  const marker = () => {
    if (props.running) return { glyph: "●", fg: theme().text.feedback.info.base }
    switch (props.row.session.outcome) {
      case "succeeded":
        return { glyph: "✓", fg: theme().text.feedback.success.base }
      case "failed":
        return { glyph: "✕", fg: theme().text.feedback.error.base }
      case "interrupted":
        return { glyph: "■", fg: theme().text.feedback.warning.base }
      default:
        return { glyph: "○", fg: theme().text.faint }
    }
  }

  const labelColour = () =>
    props.active ? theme().text.base : hovered() ? theme().text.action.secondary.hovered : theme().text.muted

  return (
    <box
      flexDirection="row"
      width="100%"
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseUp={() => context.ui.router.navigate({ type: "session", sessionID: props.row.session.id })}
    >
      <text fg={theme().text.faint} flexShrink={0} wrapMode="none">
        {props.row.prefix}
      </text>
      <text fg={marker().fg} flexShrink={0} wrapMode="none">
        {marker().glyph}{" "}
      </text>
      <text fg={labelColour()} wrapMode="none" truncate flexGrow={1} flexShrink={1} minWidth={0}>
        {props.active ? <b>{sessionLabel(props.row.session)}</b> : sessionLabel(props.row.session)}
      </text>
      <text fg={theme().text.faint} flexShrink={0} wrapMode="none">
        {" "}
        {formatTokens(totalTokens(props.row.session.tokens))} {formatCost(props.row.session.cost)}
      </text>
    </box>
  )
}

export default Plugin.define({
  id: "session-tree",
  setup(context) {
    const tree = createTree(context)
    const unslot = context.ui.slot({
      prepend: "sidebar.content",
      render: (input) => <SessionTree tree={tree} sessionID={input.sessionID} />,
    })
    return () => {
      unslot()
      tree.dispose()
    }
  },
})
