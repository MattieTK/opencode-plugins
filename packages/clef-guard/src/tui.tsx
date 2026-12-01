/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { MouseButton, type BoxRenderable, type MouseEvent } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, on, onMount, Show } from "solid-js"
import {
  parseClefMessage,
  pendingPermissions,
  selectActivePermission,
  severityFor,
  type PermissionRequestLike,
} from "./banner.ts"
import {
  buildAverageIndicator,
  buildTrack,
  roundThreshold,
  STEP_SIZE,
  stepThreshold,
  valueForPosition,
  type AverageIndicator,
  type TrackSegmentKind,
} from "./meter.ts"
import { CLEF_UPDATED_EVENT, ClefGuardRpc, parseSessionSnapshot, type SessionSnapshot } from "./rpc.ts"

type ClefStoreState = {
  snapshots: Record<string, SessionSnapshot>
}

type ClefStore = ReturnType<typeof createClefStore>

const DEFAULT_TRACK_WIDTH = 24

function createClefStore(context: Context) {
  const [state, update] = context.storage.memory<ClefStoreState>("clef-guard", {
    initial: { snapshots: {} },
  })
  const rpc = context.client.rpc(ClefGuardRpc)
  const versions = new Map<string, number>()

  const get = (sessionID: string): SessionSnapshot | undefined => state.snapshots[sessionID]

  const resolveLocation = (sessionID: string) =>
    context.data.session.get(sessionID)?.location ?? context.location ?? context.data.location.default()

  const put = (snapshot: SessionSnapshot) => {
    update((draft) => {
      draft.snapshots[snapshot.sessionID] = snapshot
    })
  }

  const load = async (sessionID: string) => {
    const version = (versions.get(sessionID) ?? 0) + 1
    versions.set(sessionID, version)
    try {
      const response = await rpc.getState({ sessionID }, { location: resolveLocation(sessionID) })
      if (versions.get(sessionID) !== version) return
      const snapshot = parseSessionSnapshot(response)
      if (snapshot) put(snapshot)
    } catch {
      // Leave state empty when the server plugin is inactive at this location.
    }
  }

  const setAskThreshold = async (sessionID: string, value: number) => {
    const next = roundThreshold(value)
    const version = (versions.get(sessionID) ?? 0) + 1
    versions.set(sessionID, version)

    const existing = get(sessionID)
    if (existing) {
      put({ ...existing, askThreshold: next, overridden: true })
    }

    try {
      const response = await rpc.setAskThreshold(
        { sessionID, askThreshold: next },
        { location: resolveLocation(sessionID) },
      )
      if (versions.get(sessionID) !== version) return
      const snapshot = parseSessionSnapshot(response)
      if (snapshot) put(snapshot)
    } catch {
      if (versions.get(sessionID) === version) void load(sessionID)
    }
  }

  const resetAskThreshold = async (sessionID: string) => {
    const version = (versions.get(sessionID) ?? 0) + 1
    versions.set(sessionID, version)
    try {
      const response = await rpc.resetAskThreshold({ sessionID }, { location: resolveLocation(sessionID) })
      if (versions.get(sessionID) !== version) return
      const snapshot = parseSessionSnapshot(response)
      if (snapshot) put(snapshot)
    } catch {
      if (versions.get(sessionID) === version) void load(sessionID)
    }
  }

  const stop = context.data.listen(({ details: event }) => {
    if (event.type === CLEF_UPDATED_EVENT) {
      const snapshot = parseSessionSnapshot(event.data)
      if (snapshot) put(snapshot)
      return
    }
    if (event.type === "session.deleted") {
      versions.delete(event.data.sessionID)
      update((draft) => {
        delete draft.snapshots[event.data.sessionID]
      })
      return
    }
    if (event.type === "session.moved" && event.data.sessionID in state.snapshots) {
      void load(event.data.sessionID)
    }
  })

  return { get, load, setAskThreshold, resetAskThreshold, dispose: stop }
}

/**
 * OpenCode's TUI permission prompt does not render `Permission.Request.message`, so this TUI part
 * surfaces the Clef score and reason in `session.composer.top` directly above the prompt.
 */
function ClefNoticeBanner(props: { sessionID: string }) {
  const context = usePlugin()

  const pending = createMemo(() => {
    const session = context.data.session.get(props.sessionID)
    return pendingPermissions(props.sessionID, {
      hasParent: Boolean(session?.parentID),
      family: context.data.session.family(props.sessionID),
      permissionsFor: (id) => context.data.session.permission.list(id),
    })
  })

  const active = createMemo<PermissionRequestLike | undefined>((previous) =>
    selectActivePermission(pending(), previous?.id),
  )

  const notice = createMemo(() => parseClefMessage(active()?.message))

  const accent = createMemo(() => {
    const current = notice()
    const feedback = context.theme.text.feedback
    if (!current || current.kind === "fallback") return feedback.warning.base
    return feedback[severityFor(current.label)].base
  })

  const heading = createMemo(() => {
    const current = notice()
    if (!current) return ""
    if (current.kind === "fallback") return "◆ Clef"
    return `◆ Clef ${current.score} ≥ ${current.threshold} · ${current.label}${current.category ? "" : " risk"}`
  })

  const detail = createMemo(() => {
    const current = notice()
    if (!current) return undefined
    return current.kind === "scored" ? current.category : current.detail
  })

  return (
    <Show when={notice()}>
      <box flexDirection="row" gap={1} flexShrink={0} paddingLeft={2} paddingRight={2} marginBottom={1} width="100%">
        <text fg={accent()} flexShrink={0} wrapMode="none">
          <b>{heading()}</b>
        </text>
        <Show when={detail()}>
          <text fg={context.theme.text.muted} wrapMode="word" flexGrow={1} flexShrink={1} minWidth={0}>
            {detail()}
          </text>
        </Show>
      </box>
    </Show>
  )
}

function ActionChip(props: { label: string; faint?: boolean; onClick: () => void }) {
  const context = usePlugin()
  const [hovered, setHovered] = createSignal(false)

  const fg = () => {
    if (hovered()) return context.theme.text.action.secondary.hovered
    return props.faint ? context.theme.text.faint : context.theme.text.muted
  }

  return (
    <box
      flexShrink={0}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseUp={(event) => {
        if (event.button !== MouseButton.LEFT) return
        event.stopPropagation()
        props.onClick()
      }}
    >
      <text fg={fg()} wrapMode="none" selectable={false}>
        {props.label}
      </text>
    </box>
  )
}

function AverageRow(props: { indicator: AverageIndicator; threshold: number }) {
  const context = usePlugin()
  const theme = () => context.theme

  const markerFg = () => {
    const current = props.indicator
    if (!current.ready) return theme().text.faint
    return current.average >= props.threshold ? theme().text.feedback.warning.base : theme().text.feedback.info.base
  }

  return (
    <Show
      when={props.indicator.ready}
      fallback={
        <text fg={theme().text.faint} wrapMode="none" truncate selectable={false}>
          {props.indicator.label}
        </text>
      }
    >
      <box flexDirection="row" width="100%" paddingLeft={2} paddingRight={2}>
        <Show when={props.indicator.ready && props.indicator.leadingSpaces > 0}>
          <text flexShrink={0} wrapMode="none" selectable={false}>
            {" ".repeat(props.indicator.ready ? props.indicator.leadingSpaces : 0)}
          </text>
        </Show>
        <Show when={props.indicator.ready && props.indicator.pointerAt === "end"}>
          <text fg={theme().text.muted} flexShrink={0} wrapMode="none" selectable={false}>
            {props.indicator.label}{" "}
          </text>
        </Show>
        <text fg={markerFg()} flexShrink={0} wrapMode="none" selectable={false}>
          ▲
        </text>
        <Show when={props.indicator.ready && props.indicator.pointerAt === "start"}>
          <text fg={theme().text.muted} flexShrink={0} wrapMode="none" selectable={false}>
            {" "}
            {props.indicator.label}
          </text>
        </Show>
      </box>
    </Show>
  )
}

function ClefSidebar(props: { store: ClefStore; sessionID: string }) {
  const context = usePlugin()
  const theme = () => context.theme

  const [trackWidth, setTrackWidth] = createSignal(DEFAULT_TRACK_WIDTH)
  const [trackHovered, setTrackHovered] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  const [dragThreshold, setDragThreshold] = createSignal<number | undefined>(undefined)
  let trackRef: BoxRenderable | undefined

  const syncTrackWidth = () => {
    if (!trackRef) return
    const width = Math.trunc(trackRef.width)
    if (width >= 2 && width !== trackWidth()) setTrackWidth(width)
  }

  onMount(() => {
    queueMicrotask(syncTrackWidth)
  })

  createEffect(
    on(
      () => props.sessionID,
      (sessionID) => {
        setDragging(false)
        setDragThreshold(undefined)
        void props.store.load(sessionID)
      },
    ),
  )

  const snapshot = createMemo(() => props.store.get(props.sessionID))
  const displayedThreshold = createMemo(() => dragThreshold() ?? snapshot()?.askThreshold ?? 0.4)

  const segments = createMemo(() => {
    const snap = snapshot()
    if (!snap) return []
    return buildTrack({
      askThreshold: displayedThreshold(),
      denyThreshold: snap.denyThreshold,
      width: trackWidth(),
    })
  })

  const averageIndicator = createMemo(() => {
    const snap = snapshot()
    if (!snap) return buildAverageIndicator({ sampleCount: 0, windowSize: 10, width: trackWidth() })
    return buildAverageIndicator({
      recentAverage: snap.recentAverage,
      sampleCount: snap.sampleCount,
      windowSize: snap.windowSize,
      width: trackWidth(),
    })
  })

  const thresholdFromMouse = (event: MouseEvent): number | undefined => {
    if (!trackRef) return undefined
    const width = Math.max(2, Math.trunc(trackRef.width))
    if (width !== trackWidth()) setTrackWidth(width)
    return valueForPosition(event.x - trackRef.x, width)
  }

  const commitThreshold = (value: number) => {
    void props.store.setAskThreshold(props.sessionID, value)
  }

  const nudge = (delta: number) => {
    commitThreshold(stepThreshold(displayedThreshold(), delta))
  }

  const handleMouseDown = (event: MouseEvent) => {
    if (event.button !== MouseButton.LEFT) return
    event.stopPropagation()
    event.preventDefault()
    const next = thresholdFromMouse(event)
    if (next === undefined) return
    setDragging(true)
    setDragThreshold(next)
  }

  const handleMouseDrag = (event: MouseEvent) => {
    if (!dragging()) return
    event.stopPropagation()
    event.preventDefault()
    const next = thresholdFromMouse(event)
    if (next !== undefined) setDragThreshold(next)
  }

  const handleMouseEnd = (event: MouseEvent) => {
    if (!dragging()) return
    event.stopPropagation()
    const next = thresholdFromMouse(event) ?? dragThreshold()
    setDragging(false)
    setDragThreshold(undefined)
    if (next !== undefined) commitThreshold(next)
  }

  const segmentColour = (kind: TrackSegmentKind) => {
    const active = dragging() || trackHovered()
    switch (kind) {
      case "filled":
        return active ? theme().text.action.primary.hovered : theme().text.action.primary.base
      case "thumb":
        return active ? theme().text.action.primary.hovered : theme().text.base
      case "deny":
        return theme().text.feedback.error.muted
      case "empty":
        return theme().text.faint
    }
  }

  const valueColour = () => {
    if (dragging()) return theme().text.action.primary.base
    return snapshot()?.overridden ? theme().text.base : theme().text.muted
  }

  return (
    <Show when={snapshot()}>
      <box flexDirection="column" flexShrink={0} marginBottom={1}>
        <box flexDirection="row" gap={1} width="100%">
          <box flexDirection="row" flexGrow={1} minWidth={0}>
            <text fg={theme().text.base} flexShrink={0} wrapMode="none">
              <b>Clef</b>
            </text>
            <text fg={theme().text.muted} flexShrink={0} wrapMode="none">
              {" "}
              ask
            </text>
          </box>
          <Show when={snapshot()?.overridden}>
            <ActionChip label="[reset]" onClick={() => void props.store.resetAskThreshold(props.sessionID)} />
          </Show>
          <Show when={snapshot()?.configured}>
            <box flexDirection="row" flexShrink={0}>
              <ActionChip label="−" onClick={() => nudge(-STEP_SIZE)} />
              <text fg={valueColour()} flexShrink={0} wrapMode="none" selectable={false}>
                {" "}
                {dragging() ? <b>{displayedThreshold().toFixed(2)}</b> : displayedThreshold().toFixed(2)}{" "}
              </text>
              <ActionChip label="+" onClick={() => nudge(STEP_SIZE)} />
            </box>
          </Show>
        </box>

        <Show
          when={snapshot()?.configured}
          fallback={
            <text fg={theme().text.faint} wrapMode="none" truncate>
              Not configured (asks on judged actions)
            </text>
          }
        >
          <box flexDirection="row" width="100%" alignItems="center">
            <ActionChip label="0 " faint={true} onClick={() => commitThreshold(0)} />
            <box
              ref={(el) => {
                trackRef = el
                syncTrackWidth()
              }}
              position="relative"
              flexDirection="row"
              flexGrow={1}
              flexShrink={1}
              minWidth={4}
              height={1}
              onSizeChange={syncTrackWidth}
            >
              <For each={segments()}>
                {(segment) => (
                  <text fg={segmentColour(segment.kind)} flexShrink={0} wrapMode="none" selectable={false}>
                    {segment.text}
                  </text>
                )}
              </For>
              {/* Permanent transparent hit layer so OpenTUI keeps mouse drag capture while track segments re-render. */}
              <box
                position="absolute"
                top={0}
                left={0}
                width="100%"
                height={1}
                zIndex={1}
                onMouseOver={() => setTrackHovered(true)}
                onMouseOut={() => setTrackHovered(false)}
                onMouseDown={handleMouseDown}
                onMouseDrag={handleMouseDrag}
                onMouseDragEnd={handleMouseEnd}
                onMouseUp={handleMouseEnd}
              />
            </box>
            <ActionChip label=" 1" faint={true} onClick={() => commitThreshold(1)} />
          </box>

          <AverageRow indicator={averageIndicator()} threshold={displayedThreshold()} />
        </Show>
      </box>
    </Show>
  )
}

export default Plugin.define({
  id: "clef-guard.tui",
  setup(context) {
    const store = createClefStore(context)

    const unslotBanner = context.ui.slot({
      append: "session.composer.top",
      render: (input) => <ClefNoticeBanner sessionID={input.sessionID} />,
    })

    const unslotSidebar = context.ui.slot({
      append: "sidebar.content",
      render: (input) => <ClefSidebar store={store} sessionID={input.sessionID} />,
    })

    return () => {
      unslotBanner()
      unslotSidebar()
      store.dispose()
    }
  },
})
