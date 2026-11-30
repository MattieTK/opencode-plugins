/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { Context, PanelInput } from "@opencode/plugin/tui/context"
import type { FileDiffInfo, SessionMessageInfo } from "@opencode/client"
import { DiffRenderable, pathToFiletype, SyntaxStyle, type ScrollBoxRenderable } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import {
  clampIndex,
  EMPTY_RENAME_OVERRIDES,
  formatDisplayPath,
  isLocationSwitchError,
  pairRenamedFiles,
  renamePairKey,
  selectSessionTurnRange,
  sortFiles,
  splitPatchIntoChangeHunks,
  summariseFiles,
  type DisplayFileDiff,
  type RenameOverrides,
} from "./diff"

declare module "@opentui/solid" {
  interface OpenTUIComponents {
    diff: typeof DiffRenderable
  }
}

const PLUGIN_ID = "session-diff"
const PANEL_NAME = `${PLUGIN_ID}.panel`
const REFRESH_DELAY_MS = 300
const MESSAGE_PAGE_SIZE = 100
const FULL_DIFF_CONTEXT_INSET = 3
const HUNKS_CONTEXT_LINES = 3

type DiffSource = "session" | "branch" | "working"
type SourcePreference = "auto" | "branch" | "working"
type ViewMode = "unified" | "split"
type DiffScope = "full" | "hunks"

type SessionDiffEntry = {
  readonly files: readonly FileDiffInfo[]
  readonly source: DiffSource
  readonly preference: SourcePreference
  readonly loading: boolean
  readonly loaded: boolean
  readonly error?: string
}

type DiffStoreState = {
  sessions: Record<string, SessionDiffEntry>
  overrides: Record<string, RenameOverrides>
}

type DiffStore = ReturnType<typeof createDiffStore>

const EMPTY_ENTRY: SessionDiffEntry = {
  files: [],
  source: "session",
  preference: "auto",
  loading: false,
  loaded: false,
}

const NEXT_PREFERENCE: Record<SourcePreference, SourcePreference> = {
  auto: "branch",
  branch: "working",
  working: "auto",
}

function createDiffStore(context: Context) {
  const [state, update] = context.storage.memory<DiffStoreState>(PLUGIN_ID, {
    initial: { sessions: {}, overrides: {} },
  })
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const versions = new Map<string, number>()

  const get = (sessionID: string): SessionDiffEntry => state.sessions[sessionID] ?? EMPTY_ENTRY
  const getOverrides = (sessionID: string): RenameOverrides => state.overrides?.[sessionID] ?? EMPTY_RENAME_OVERRIDES

  const pair = (sessionID: string, deletedFile: string, addedFile: string) => {
    const key = renamePairKey(deletedFile, addedFile)
    update((draft) => {
      draft.overrides ??= {}
      const current = draft.overrides[sessionID] ?? EMPTY_RENAME_OVERRIDES
      // Clear any previous pairing referencing the same deleted file.
      const nextPairs: Record<string, string> = {}
      for (const [added, deleted] of Object.entries(current.pairs)) {
        if (deleted !== deletedFile && added !== addedFile) nextPairs[added] = deleted
      }
      nextPairs[addedFile] = deletedFile
      draft.overrides[sessionID] = {
        pairs: nextPairs,
        unpaired: current.unpaired.filter((entry) => entry !== key),
      }
    })
  }

  const unpair = (sessionID: string, deletedFile: string, addedFile: string) => {
    const key = renamePairKey(deletedFile, addedFile)
    update((draft) => {
      draft.overrides ??= {}
      const current = draft.overrides[sessionID] ?? EMPTY_RENAME_OVERRIDES
      const nextPairs = { ...current.pairs }
      delete nextPairs[addedFile]
      const nextUnpaired = current.unpaired.includes(key) ? current.unpaired : [...current.unpaired, key]
      draft.overrides[sessionID] = {
        pairs: nextPairs,
        unpaired: nextUnpaired,
      }
    })
  }

  const fetchMessagesByType = async (
    sessionID: string,
    type: "user" | "location-switched",
    limit: number,
    order: "asc" | "desc",
    paginate: boolean,
  ): Promise<SessionMessageInfo[]> => {
    const collected: SessionMessageInfo[] = []
    let cursor: string | undefined
    do {
      const page = await context.client.message.list(
        cursor ? { sessionID, type, limit, cursor } : { sessionID, type, limit, order },
      )
      collected.push(...page.data)
      cursor = paginate && page.data.length >= limit ? (page.cursor.next ?? undefined) : undefined
    } while (cursor)
    return collected
  }

  const resolveLocation = async (sessionID: string, switches?: readonly SessionMessageInfo[]) => {
    const latestSwitch = switches?.[0]
    if (latestSwitch?.type === "location-switched") return latestSwitch.location
    const session =
      context.data.session.get(sessionID) ?? (await context.client.session.get({ sessionID }).catch(() => undefined))
    return session?.location ?? context.location
  }

  const fetchVcsDiff = async (
    sessionID: string,
    mode: "branch" | "working",
    switches?: readonly SessionMessageInfo[],
  ): Promise<{ files: FileDiffInfo[]; source: "branch" | "working" }> => {
    const location = await resolveLocation(sessionID, switches)
    if (mode === "branch") {
      try {
        const response = await context.client.vcs.diff({
          location,
          mode: "branch",
          untracked: "files",
        })
        return { files: sortFiles(response.data), source: "branch" }
      } catch {
        // Fall back to working copy when the repository has no base branch or merge-base.
      }
    }
    const response = await context.client.vcs.diff({
      location,
      mode: "working",
      untracked: "files",
    })
    return { files: sortFiles(response.data), source: "working" }
  }

  const fetchSessionDiff = async (
    sessionID: string,
    preference: SourcePreference,
  ): Promise<{ files: FileDiffInfo[]; source: DiffSource }> => {
    const switches = await fetchMessagesByType(sessionID, "location-switched", 1, "desc", false)

    if (preference === "branch" || preference === "working") {
      return fetchVcsDiff(sessionID, preference, switches)
    }

    const users = await fetchMessagesByType(sessionID, "user", MESSAGE_PAGE_SIZE, "asc", true)
    const range = selectSessionTurnRange([...users, ...switches])

    if (!range) {
      if (switches.length > 0) {
        return fetchVcsDiff(sessionID, "branch", switches)
      }
      return { files: [], source: "session" }
    }

    for (const from of range.fromCandidates) {
      try {
        const files = await context.client.session.diff({
          sessionID,
          from,
          to: range.to,
        })
        // If an earlier turn crossed a worktree move and subsequent turns had no edits,
        // fall back to the worktree's branch diff so committed worktree changes still appear.
        if (files.length === 0 && switches.length > 0) {
          return fetchVcsDiff(sessionID, "branch", switches)
        }
        return { files: sortFiles(files), source: "session" }
      } catch (error) {
        if (isLocationSwitchError(error)) continue
        throw error
      }
    }

    // Every candidate turn spanned a location change (e.g. a worktree move mid-turn).
    return fetchVcsDiff(sessionID, "branch", switches)
  }

  const load = async (sessionID: string, nextPreference?: SourcePreference) => {
    const version = (versions.get(sessionID) ?? 0) + 1
    versions.set(sessionID, version)
    const preference = nextPreference ?? get(sessionID).preference ?? "auto"

    update((draft) => {
      const existing = draft.sessions[sessionID] ?? EMPTY_ENTRY
      draft.sessions[sessionID] = { ...existing, preference, loading: true, error: undefined }
    })

    try {
      const result = await fetchSessionDiff(sessionID, preference)
      if (versions.get(sessionID) !== version) return
      update((draft) => {
        draft.sessions[sessionID] = {
          files: result.files,
          source: result.source,
          preference,
          loading: false,
          loaded: true,
        }
      })
    } catch (error) {
      if (versions.get(sessionID) !== version) return
      update((draft) => {
        const existing = draft.sessions[sessionID] ?? EMPTY_ENTRY
        draft.sessions[sessionID] = {
          ...existing,
          preference,
          loading: false,
          loaded: true,
          error: error instanceof Error ? error.message : String(error),
        }
      })
    }
  }

  const cycleSource = (sessionID: string) => {
    const current = get(sessionID).preference ?? "auto"
    void load(sessionID, NEXT_PREFERENCE[current])
  }

  const scheduleRefresh = (sessionID: string) => {
    if (!(sessionID in state.sessions)) return
    clearTimeout(timers.get(sessionID))
    timers.set(
      sessionID,
      setTimeout(() => {
        timers.delete(sessionID)
        void load(sessionID)
      }, REFRESH_DELAY_MS),
    )
  }

  const stop = context.data.listen(({ details: event }) => {
    switch (event.type) {
      case "session.tool.success":
      case "session.step.ended":
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
      case "session.idle":
      case "session.revert.staged":
      case "session.revert.cleared":
      case "session.revert.committed":
      case "session.moved":
        scheduleRefresh(event.data.sessionID)
        return
      case "session.deleted":
        clearTimeout(timers.get(event.data.sessionID))
        timers.delete(event.data.sessionID)
        versions.delete(event.data.sessionID)
        update((draft) => {
          delete draft.sessions[event.data.sessionID]
          if (draft.overrides) delete draft.overrides[event.data.sessionID]
        })
        return
    }
  })

  const dispose = () => {
    stop()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }

  return { get, getOverrides, pair, unpair, load, cycleSource, dispose }
}

function buildSyntaxStyle(theme: Context["theme"], owner: Context["renderer"]["nativeScene"]): SyntaxStyle {
  const { syntax, markdown, text } = theme
  const rule = (
    scope: string[],
    foreground: typeof text.base,
    extra?: { bold?: boolean; italic?: boolean; underline?: boolean },
  ) => ({
    scope,
    style: { foreground, ...extra },
  })
  return SyntaxStyle.fromTheme(
    [
      rule(["default"], text.base),
      rule(["comment", "comment.documentation"], syntax.comment, { italic: true }),
      rule(["string", "symbol", "character", "character.special"], syntax.string),
      rule(["number", "boolean", "constant", "float"], syntax.number),
      rule(
        [
          "keyword",
          "keyword.return",
          "keyword.conditional",
          "keyword.repeat",
          "keyword.coroutine",
          "keyword.directive",
          "keyword.modifier",
          "keyword.exception",
        ],
        syntax.keyword,
        { italic: true },
      ),
      rule(["keyword.import", "keyword.export", "string.escape", "string.regexp", "tag.attribute"], syntax.keyword),
      rule(["keyword.type"], syntax.type, { bold: true, italic: true }),
      rule(["keyword.function", "function", "function.method", "variable.member", "constructor"], syntax.function),
      rule(
        ["operator", "keyword.operator", "punctuation.delimiter", "punctuation.special", "tag.delimiter"],
        syntax.operator,
      ),
      rule(
        ["variable", "variable.parameter", "function.call", "function.method.call", "property", "parameter", "field"],
        syntax.variable,
      ),
      rule(["type", "module", "class", "namespace"], syntax.type),
      rule(["type.definition"], syntax.type, { bold: true }),
      rule(["punctuation", "punctuation.bracket"], syntax.punctuation),
      rule(
        ["variable.builtin", "type.builtin", "function.builtin", "constant.builtin", "tag"],
        text.feedback.error.base,
      ),
      rule(["markup.heading", "markup.heading.1", "markup.heading.2", "markup.heading.3"], markdown.heading, {
        bold: true,
      }),
      rule(["markup.bold", "markup.strong"], markdown.strong, { bold: true }),
      rule(["markup.italic"], markdown.emphasis, { italic: true }),
      rule(["markup.raw", "markup.raw.block", "markup.raw.inline"], markdown.code),
      rule(["markup.link", "markup.link.url"], markdown.link, { underline: true }),
      rule(["markup.link.label"], markdown.linkText, { underline: true }),
    ],
    owner,
  )
}

function statusMeta(status: DisplayFileDiff["status"], context: Context) {
  switch (status) {
    case "added":
      return { glyph: "A", fg: context.theme.diff.text.added }
    case "deleted":
      return { glyph: "D", fg: context.theme.diff.text.removed }
    case "renamed":
      return { glyph: "R", fg: context.theme.text.feedback.warning.base }
    default:
      return { glyph: "M", fg: context.theme.text.feedback.info.base }
  }
}

function counterpartCandidates(file: DisplayFileDiff, files: readonly DisplayFileDiff[]): DisplayFileDiff[] {
  if (file.status === "added") return files.filter((candidate) => candidate.status === "deleted")
  if (file.status === "deleted") return files.filter((candidate) => candidate.status === "added")
  return []
}

function SidebarChangedFiles(props: { store: DiffStore; sessionID: string }) {
  const context = usePlugin()
  const [hovered, setHovered] = createSignal(false)

  createEffect(
    on(
      () => props.sessionID,
      (sessionID) => void props.store.load(sessionID),
    ),
  )

  const entry = createMemo(() => props.store.get(props.sessionID))
  const displayFiles = createMemo(() => pairRenamedFiles(entry().files, props.store.getOverrides(props.sessionID)))
  const summary = createMemo(() => summariseFiles(displayFiles()))
  const panelOpen = createMemo(() => {
    const active = context.ui.panel.current()
    return active?.name === PANEL_NAME && active.sessionID === props.sessionID
  })

  const togglePanel = () => {
    if (panelOpen()) {
      context.ui.panel.close()
      return
    }
    context.ui.panel.open(PANEL_NAME, { presentation: "panel" })
  }

  const actionColour = () =>
    hovered() ? context.theme.text.action.secondary.hovered : context.theme.text.action.secondary.base

  return (
    <box
      flexDirection="column"
      flexShrink={0}
      marginBottom={1}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseUp={togglePanel}
    >
      <box flexDirection="row" gap={1} width="100%">
        <box flexDirection="row" flexGrow={1} minWidth={0}>
          <text fg={context.theme.text.base} flexShrink={0} wrapMode="none">
            <b>Changed files</b>
          </text>
          <Show when={summary().files > 0}>
            <text fg={context.theme.text.muted} flexShrink={0} wrapMode="none">
              {" "}
              ({summary().files})
            </text>
          </Show>
        </box>
        <text fg={actionColour()} flexShrink={0} wrapMode="none">
          {panelOpen() ? "[close]" : "[open]"}
        </text>
      </box>
      <box flexDirection="row" gap={1} width="100%">
        <Show
          when={summary().files > 0}
          fallback={
            <text fg={context.theme.text.faint} wrapMode="none" truncate>
              {entry().loading && !entry().loaded ? "Loading session diff…" : "No files changed yet"}
            </text>
          }
        >
          <box flexDirection="row" flexGrow={1} minWidth={0}>
            <text fg={context.theme.diff.text.added} flexShrink={0} wrapMode="none">
              +{summary().additions}
            </text>
            <text fg={context.theme.diff.text.removed} flexShrink={0} wrapMode="none">
              {" "}
              -{summary().deletions}
            </text>
            <Show when={entry().source !== "session"}>
              <text fg={context.theme.text.faint} flexShrink={1} minWidth={0} wrapMode="none" truncate>
                {" "}
                · {entry().source}
              </text>
            </Show>
          </box>
        </Show>
      </box>
    </box>
  )
}

function FileListView(props: {
  panel: PanelInput
  entry: SessionDiffEntry
  files: readonly DisplayFileDiff[]
  selectedIndex: number
  onSelectIndex: (index: number) => void
  onOpenFile: (file: DisplayFileDiff) => void
  onCompareFile: (file: DisplayFileDiff) => void
  onUnpairFile: (file: DisplayFileDiff) => void
  onCycleSource: () => void
  onRefresh: () => void
}) {
  const context = usePlugin()
  let scrollRef: ScrollBoxRenderable | undefined

  const summary = createMemo(() => summariseFiles(props.files))
  const selectedFile = createMemo(() => props.files[props.selectedIndex])
  const canCompareSelected = createMemo(() => {
    const file = selectedFile()
    return file ? counterpartCandidates(file, props.files).length > 0 : false
  })
  const canUnpairSelected = createMemo(() => selectedFile()?.status === "renamed")

  const moveSelection = (next: number) => {
    const count = props.files.length
    if (count === 0) return
    const clamped = clampIndex(next, count)
    props.onSelectIndex(clamped)
    scrollRef?.scrollChildIntoView(`session-diff-file-${clamped}`, { align: "nearest", inset: 1 })
  }

  const openSelected = () => {
    const file = selectedFile()
    if (file) props.onOpenFile(file)
  }

  const compareSelected = () => {
    const file = selectedFile()
    if (file) props.onCompareFile(file)
  }

  const unpairSelected = () => {
    const file = selectedFile()
    if (file?.status === "renamed") props.onUnpairFile(file)
  }

  context.keymap.layer(() => ({
    commands: [
      {
        id: "session_diff.list.down",
        title: "Next changed file",
        group: "Session Diff",
        bind: "j,down",
        run: () => moveSelection(props.selectedIndex + 1),
      },
      {
        id: "session_diff.list.up",
        title: "Previous changed file",
        group: "Session Diff",
        bind: "k,up",
        run: () => moveSelection(props.selectedIndex - 1),
      },
      {
        id: "session_diff.list.first",
        title: "First changed file",
        group: "Session Diff",
        bind: "g,home",
        run: () => moveSelection(0),
      },
      {
        id: "session_diff.list.last",
        title: "Last changed file",
        group: "Session Diff",
        bind: "shift+g,end",
        run: () => moveSelection(props.files.length - 1),
      },
      {
        id: "session_diff.list.open",
        title: "Open full diff",
        group: "Session Diff",
        bind: "return,l,right",
        run: openSelected,
      },
      {
        id: "session_diff.list.compare",
        title: "Compare added/deleted file as rename",
        group: "Session Diff",
        bind: "x",
        run: compareSelected,
      },
      {
        id: "session_diff.list.unpair",
        title: "Split renamed file into added and deleted",
        group: "Session Diff",
        bind: "u",
        run: unpairSelected,
      },
      {
        id: "session_diff.list.source",
        title: "Cycle diff source (auto/branch/working)",
        group: "Session Diff",
        bind: "s",
        run: props.onCycleSource,
      },
      {
        id: "session_diff.list.refresh",
        title: "Refresh changed files",
        group: "Session Diff",
        bind: "r",
        run: props.onRefresh,
      },
      {
        id: "session_diff.list.fullscreen",
        title: "Toggle fullscreen",
        group: "Session Diff",
        bind: "f",
        run: props.panel.toggleFullscreen,
      },
      {
        id: "session_diff.list.close",
        title: "Close changed files panel",
        group: "Session Diff",
        bind: "escape,q",
        run: props.panel.close,
      },
    ],
  }))

  const footerHint = () => {
    const extra = canUnpairSelected() ? " · u unpair" : canCompareSelected() ? " · x compare" : ""
    return `j/k select · enter diff${extra} · s source · f full · esc close`
  }

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      backgroundColor={context.theme.background.base}
      onMouseUp={() => props.panel.focus()}
    >
      <box
        flexDirection="row"
        gap={1}
        width="100%"
        paddingLeft={1}
        paddingRight={1}
        paddingTop={1}
        paddingBottom={1}
        border={["bottom"]}
        borderColor={props.panel.focused ? context.theme.text.action.primary.base : context.theme.border.base}
        flexShrink={0}
      >
        <box flexDirection="row" flexGrow={1} minWidth={0}>
          <text fg={context.theme.text.base} flexShrink={0} wrapMode="none">
            <b>Changed files</b>
          </text>
          <Show when={summary().files > 0}>
            <text fg={context.theme.text.muted} flexShrink={0} wrapMode="none">
              {" "}
              ({summary().files})
            </text>
          </Show>
        </box>
        <Show when={summary().files > 0}>
          <box flexDirection="row" flexShrink={0}>
            <text fg={context.theme.diff.text.added} flexShrink={0} wrapMode="none">
              +{summary().additions}
            </text>
            <text fg={context.theme.diff.text.removed} flexShrink={0} wrapMode="none">
              {" "}
              -{summary().deletions}
            </text>
          </box>
        </Show>
        <ActionChip label={`[${props.entry.source}]`} onClick={props.onCycleSource} />
        <ActionChip label={props.entry.loading ? "…" : "↻"} onClick={props.onRefresh} />
        <ActionChip label="×" onClick={props.panel.close} />
      </box>

      <Show
        when={!props.entry.error}
        fallback={
          <box padding={2} flexDirection="column" gap={1} flexGrow={1}>
            <text fg={context.theme.text.feedback.error.base}>Could not load session diff</text>
            <text fg={context.theme.text.muted}>{props.entry.error}</text>
            <ActionChip label="[retry]" onClick={props.onRefresh} />
          </box>
        }
      >
        <Show
          when={props.files.length > 0}
          fallback={
            <box padding={2} flexDirection="column" gap={1} flexGrow={1}>
              <text fg={context.theme.text.muted}>
                {props.entry.loading ? "Loading changed files…" : "No files have changed in this session yet."}
              </text>
            </box>
          }
        >
          <scrollbox
            ref={(el) => {
              scrollRef = el
            }}
            scrollY={true}
            flexGrow={1}
            flexShrink={1}
            width="100%"
            paddingTop={1}
            paddingBottom={1}
          >
            <For each={props.files}>
              {(file, index) => (
                <FileRow
                  id={`session-diff-file-${index()}`}
                  file={file}
                  selected={index() === props.selectedIndex}
                  onHover={() => props.onSelectIndex(index())}
                  onClick={() => {
                    props.onSelectIndex(index())
                    props.onOpenFile(file)
                  }}
                />
              )}
            </For>
          </scrollbox>
        </Show>
      </Show>

      <box
        flexDirection="row"
        width="100%"
        paddingLeft={1}
        paddingRight={1}
        border={["top"]}
        borderColor={context.theme.border.base}
        flexShrink={0}
      >
        <text fg={context.theme.text.faint} wrapMode="none" truncate>
          {footerHint()}
        </text>
      </box>
    </box>
  )
}

function FileRow(props: {
  id: string
  file: DisplayFileDiff
  selected: boolean
  onHover: () => void
  onClick: () => void
}) {
  const context = usePlugin()
  const parts = createMemo(() => formatDisplayPath(props.file))
  const status = createMemo(() => statusMeta(props.file.status, context))

  return (
    <box
      id={props.id}
      flexDirection="row"
      gap={1}
      width="100%"
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={props.selected ? context.theme.background.raised.high : undefined}
      onMouseOver={props.onHover}
      onMouseUp={props.onClick}
    >
      <text fg={props.selected ? context.theme.text.action.primary.base : context.theme.text.faint} flexShrink={0}>
        {props.selected ? "▸" : " "}
      </text>
      <text fg={status().fg} flexShrink={0} wrapMode="none">
        {status().glyph}
      </text>
      <box flexDirection="row" flexGrow={1} flexShrink={1} minWidth={0}>
        <Show when={parts().dir.length > 0}>
          <text fg={context.theme.text.faint} flexShrink={1} minWidth={0} wrapMode="none" truncate>
            {parts().dir}
          </text>
        </Show>
        <text
          fg={props.selected ? context.theme.text.base : context.theme.text.muted}
          flexShrink={0}
          wrapMode="none"
          truncate
        >
          {props.selected ? <b>{parts().name}</b> : parts().name}
        </text>
      </box>
      <box flexDirection="row" flexShrink={0}>
        <Show when={props.file.additions > 0}>
          <text fg={context.theme.diff.text.added} flexShrink={0} wrapMode="none">
            +{props.file.additions}
          </text>
        </Show>
        <Show when={props.file.deletions > 0}>
          <text fg={context.theme.diff.text.removed} flexShrink={0} wrapMode="none">
            {props.file.additions > 0 ? " " : ""}-{props.file.deletions}
          </text>
        </Show>
      </box>
    </box>
  )
}

function ActionChip(props: { label: string; active?: boolean; onClick: () => void }) {
  const context = usePlugin()
  const [hovered, setHovered] = createSignal(false)

  const fg = () => {
    if (hovered()) return context.theme.text.action.secondary.hovered
    if (props.active) return context.theme.text.base
    return context.theme.text.muted
  }

  return (
    <box
      flexShrink={0}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseUp={(event) => {
        event.stopPropagation()
        props.onClick()
      }}
    >
      <text fg={fg()} wrapMode="none">
        {props.label}
      </text>
    </box>
  )
}

function FullDiffView(props: {
  panel: PanelInput
  file: DisplayFileDiff
  fileIndex: number
  fileCount: number
  canCompare: boolean
  viewMode: ViewMode
  diffScope: DiffScope
  onBack: () => void
  onStepFile: (delta: number) => void
  onCompare: () => void
  onUnpair: () => void
  onToggleViewMode: () => void
  onToggleDiffScope: () => void
  onToggleFullscreen: () => void
  onRefresh: () => void
}) {
  const context = usePlugin()
  const [changeIndex, setChangeIndex] = createSignal(0)
  let scrollRef: ScrollBoxRenderable | undefined
  let diffRef: DiffRenderable | undefined

  let ownedSyntaxStyle: SyntaxStyle | undefined
  const syntaxStyle = createMemo(() => {
    const previous = ownedSyntaxStyle
    const next = buildSyntaxStyle(context.theme, context.renderer.nativeScene)
    ownedSyntaxStyle = next
    if (previous) void context.renderer.idle().then(() => previous.destroy())
    return next
  })

  onCleanup(() => {
    const current = ownedSyntaxStyle
    ownedSyntaxStyle = undefined
    if (current) void context.renderer.idle().then(() => current.destroy())
  })

  const prepared = createMemo(() =>
    splitPatchIntoChangeHunks(
      props.file.patch,
      props.diffScope === "hunks" ? { contextLines: HUNKS_CONTEXT_LINES } : undefined,
    ),
  )

  const filetype = createMemo(() => pathToFiletype(props.file.file))
  const status = createMemo(() => statusMeta(props.file.status, context))
  const displayPath = createMemo(() => formatDisplayPath(props.file))
  const activeChange = createMemo(() => prepared().changes[changeIndex()])

  const scrollToChange = (index: number) => {
    const { changes, changeHunkIndices } = prepared()
    if (changes.length === 0 || !scrollRef || !diffRef) return
    const clamped = clampIndex(index, changes.length)
    setChangeIndex(clamped)

    const hunkIndex = changeHunkIndices[clamped]
    const offsets = diffRef.getHunkRowOffsets()
    const rowOffset = offsets[hunkIndex]
    if (rowOffset === undefined) return

    const inset = props.diffScope === "full" ? FULL_DIFF_CONTEXT_INSET : 0
    scrollRef.scrollTo(Math.max(0, rowOffset - inset))
  }

  const jumpToChange = (index: number) => {
    const count = prepared().changes.length
    if (count === 0) return
    const clamped = clampIndex(index, count)
    setChangeIndex(clamped)
    scrollToChange(clamped)
  }

  // Land on the first diffed part whenever the opened file, view mode, or scope changes.
  // DiffRenderable queues split-view rebuilds on a microtask, so wait a microtask + layout pass.
  createEffect(
    on(
      () => [props.file.file, props.file.previousFile, props.file.patch, props.viewMode, props.diffScope] as const,
      () => {
        const count = prepared().changes.length
        setChangeIndex(0)
        if (count === 0) {
          scrollRef?.scrollTo(0)
          return
        }
        queueMicrotask(() => {
          scrollRef?.afterLayout(() => scrollToChange(0))
        })
      },
    ),
  )

  context.keymap.layer(() => ({
    commands: [
      {
        id: "session_diff.diff.next_change",
        title: "Next diffed part",
        group: "Session Diff",
        bind: "j",
        run: () => jumpToChange(changeIndex() + 1),
      },
      {
        id: "session_diff.diff.prev_change",
        title: "Previous diffed part",
        group: "Session Diff",
        bind: "k",
        run: () => jumpToChange(changeIndex() - 1),
      },
      {
        id: "session_diff.diff.scroll_down",
        title: "Scroll diff down",
        group: "Session Diff",
        bind: "down",
        run: () => scrollRef?.scrollBy(3),
      },
      {
        id: "session_diff.diff.scroll_up",
        title: "Scroll diff up",
        group: "Session Diff",
        bind: "up",
        run: () => scrollRef?.scrollBy(-3),
      },
      {
        id: "session_diff.diff.half_page_down",
        title: "Scroll diff half page down",
        group: "Session Diff",
        bind: "ctrl+d,pagedown",
        run: () => scrollRef?.scrollBy(0.5, "viewport"),
      },
      {
        id: "session_diff.diff.half_page_up",
        title: "Scroll diff half page up",
        group: "Session Diff",
        bind: "ctrl+u,pageup",
        run: () => scrollRef?.scrollBy(-0.5, "viewport"),
      },
      {
        id: "session_diff.diff.first_change",
        title: "First diffed part",
        group: "Session Diff",
        bind: "g",
        run: () => {
          if (prepared().changes.length > 0) jumpToChange(0)
          else scrollRef?.scrollTo(0)
        },
      },
      {
        id: "session_diff.diff.top",
        title: "Top of file",
        group: "Session Diff",
        bind: "home",
        run: () => scrollRef?.scrollTo(0),
      },
      {
        id: "session_diff.diff.last_change",
        title: "Last diffed part",
        group: "Session Diff",
        bind: "shift+g,end",
        run: () => {
          const count = prepared().changes.length
          if (count > 0) jumpToChange(count - 1)
          else scrollRef?.scrollTo(Number.POSITIVE_INFINITY)
        },
      },
      {
        id: "session_diff.diff.next_file",
        title: "Next changed file",
        group: "Session Diff",
        bind: "],n",
        run: () => props.onStepFile(1),
      },
      {
        id: "session_diff.diff.prev_file",
        title: "Previous changed file",
        group: "Session Diff",
        bind: "[,p",
        run: () => props.onStepFile(-1),
      },
      {
        id: "session_diff.diff.compare",
        title: "Compare added/deleted file as rename",
        group: "Session Diff",
        bind: "x",
        run: () => {
          if (props.canCompare) props.onCompare()
        },
      },
      {
        id: "session_diff.diff.unpair",
        title: "Split renamed file into added and deleted",
        group: "Session Diff",
        bind: "u",
        run: () => {
          if (props.file.status === "renamed") props.onUnpair()
        },
      },
      {
        id: "session_diff.diff.toggle_view",
        title: "Toggle unified or split diff",
        group: "Session Diff",
        bind: "v",
        run: props.onToggleViewMode,
      },
      {
        id: "session_diff.diff.toggle_scope",
        title: "Toggle full file or hunks only",
        group: "Session Diff",
        bind: "c",
        run: props.onToggleDiffScope,
      },
      {
        id: "session_diff.diff.fullscreen",
        title: "Toggle fullscreen",
        group: "Session Diff",
        bind: "f",
        run: props.onToggleFullscreen,
      },
      {
        id: "session_diff.diff.refresh",
        title: "Refresh session diff",
        group: "Session Diff",
        bind: "r",
        run: props.onRefresh,
      },
      {
        id: "session_diff.diff.back",
        title: "Back to changed files list",
        group: "Session Diff",
        bind: "escape,b,backspace",
        run: props.onBack,
      },
      {
        id: "session_diff.diff.close",
        title: "Close panel",
        group: "Session Diff",
        bind: "q",
        run: props.panel.close,
      },
    ],
  }))

  const changeLineLabel = () => {
    const change = activeChange()
    if (!change) return ""
    const line = change.newStart > 0 ? change.newStart : change.oldStart
    return line > 0 ? ` L${line}` : ""
  }

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      backgroundColor={context.theme.background.base}
      onMouseUp={() => props.panel.focus()}
    >
      <box
        flexDirection="row"
        gap={1}
        width="100%"
        paddingLeft={1}
        paddingRight={1}
        paddingTop={1}
        paddingBottom={1}
        border={["bottom"]}
        borderColor={props.panel.focused ? context.theme.text.action.primary.base : context.theme.border.base}
        flexShrink={0}
      >
        <ActionChip label="[← files]" onClick={props.onBack} />
        <text fg={status().fg} flexShrink={0} wrapMode="none">
          {status().glyph}
        </text>
        <box flexDirection="row" flexGrow={1} flexShrink={1} minWidth={0}>
          <Show when={displayPath().dir.length > 0}>
            <text fg={context.theme.text.faint} flexShrink={1} minWidth={0} wrapMode="none" truncate>
              {displayPath().dir}
            </text>
          </Show>
          <text fg={context.theme.text.base} flexShrink={0} wrapMode="none" truncate>
            <b>{displayPath().name}</b>
          </text>
          <Show when={props.file.more}>
            <text fg={context.theme.text.feedback.warning.base} flexShrink={0} wrapMode="none">
              {" "}
              (truncated)
            </text>
          </Show>
        </box>
        <box flexDirection="row" flexShrink={0}>
          <text fg={context.theme.diff.text.added} flexShrink={0} wrapMode="none">
            +{props.file.additions}
          </text>
          <text fg={context.theme.diff.text.removed} flexShrink={0} wrapMode="none">
            {" "}
            -{props.file.deletions}
          </text>
        </box>
        <Show when={prepared().changes.length > 0}>
          <box flexDirection="row" flexShrink={0}>
            <text fg={context.theme.text.muted} flexShrink={0} wrapMode="none">
              ·{" "}
            </text>
            <text fg={context.theme.text.base} flexShrink={0} wrapMode="none">
              {changeIndex() + 1}/{prepared().changes.length}
            </text>
            <Show when={changeLineLabel().length > 0}>
              <text fg={context.theme.text.muted} flexShrink={0} wrapMode="none">
                {changeLineLabel()}
              </text>
            </Show>
          </box>
        </Show>
        <Show when={props.fileCount > 1}>
          <text fg={context.theme.text.faint} flexShrink={0} wrapMode="none">
            · file {props.fileIndex + 1}/{props.fileCount}
          </text>
        </Show>
        <Show when={props.file.status === "renamed"}>
          <ActionChip label="[unpair]" onClick={props.onUnpair} />
        </Show>
        <Show when={props.canCompare}>
          <ActionChip label="[compare]" onClick={props.onCompare} />
        </Show>
        <ActionChip label={`[${props.viewMode}]`} onClick={props.onToggleViewMode} />
        <ActionChip label={`[${props.diffScope}]`} onClick={props.onToggleDiffScope} />
        <ActionChip
          label={props.panel.presentation === "fullscreen" ? "[side]" : "[full]"}
          onClick={props.onToggleFullscreen}
        />
      </box>

      <Show
        when={prepared().hasContent}
        fallback={
          <box padding={2} flexDirection="column" gap={1} flexGrow={1}>
            <text fg={context.theme.text.muted}>
              {props.file.status === "renamed"
                ? "Identical file contents (pure rename)."
                : "No textual diff available for this file."}
            </text>
            <Show when={props.file.status !== "renamed" && props.file.patch.trim().length > 0}>
              <text fg={context.theme.text.faint}>{props.file.patch.trim()}</text>
            </Show>
          </box>
        }
      >
        <scrollbox
          ref={(el) => {
            scrollRef = el
          }}
          scrollY={true}
          flexGrow={1}
          flexShrink={1}
          width="100%"
        >
          <diff
            ref={(el) => {
              diffRef = el
            }}
            diff={prepared().patch}
            view={props.viewMode}
            filetype={filetype()}
            syntaxStyle={syntaxStyle()}
            wrapMode="word"
            showLineNumbers={true}
            width="100%"
            fg={context.theme.text.base}
            addedBg={context.theme.diff.background.added}
            removedBg={context.theme.diff.background.removed}
            contextBg={context.theme.diff.background.context}
            addedSignColor={context.theme.diff.text.added}
            removedSignColor={context.theme.diff.text.removed}
            lineNumberFg={context.theme.diff.lineNumber.text}
            lineNumberBg={context.theme.background.base}
            addedLineNumberBg={context.theme.diff.lineNumber.background.added}
            removedLineNumberBg={context.theme.diff.lineNumber.background.removed}
          />
        </scrollbox>
      </Show>

      <box
        flexDirection="row"
        width="100%"
        paddingLeft={1}
        paddingRight={1}
        border={["top"]}
        borderColor={context.theme.border.base}
        flexShrink={0}
      >
        <text fg={context.theme.text.faint} wrapMode="none" truncate>
          j/k next/prev change · ↑/↓ scroll · [/] file · v split/unified · c full/hunks
          {props.file.status === "renamed" ? " · u unpair" : props.canCompare ? " · x compare" : ""} · esc files
        </text>
      </box>
    </box>
  )
}

function DiffPanel(props: { panel: PanelInput; store: DiffStore }) {
  const context = usePlugin()
  const [selectedIndex, setSelectedIndex] = createSignal(0)
  const [openFilePath, setOpenFilePath] = createSignal<string | undefined>(undefined)
  const [viewMode, setViewMode] = createSignal<ViewMode>("unified")
  const [diffScope, setDiffScope] = createSignal<DiffScope>("full")
  let expandedForDiff = false

  onMount(() => {
    props.panel.focus()
  })

  createEffect(
    on(
      () => props.panel.sessionID,
      (sessionID) => {
        setSelectedIndex(0)
        setOpenFilePath(undefined)
        expandedForDiff = false
        void props.store.load(sessionID)
      },
    ),
  )

  const entry = createMemo(() => props.store.get(props.panel.sessionID))
  const files = createMemo(() => pairRenamedFiles(entry().files, props.store.getOverrides(props.panel.sessionID)))

  createEffect(() => {
    const count = files().length
    setSelectedIndex((current) => clampIndex(current, count))
  })

  const openFileIndex = createMemo(() => {
    const target = openFilePath()
    if (!target) return -1
    return files().findIndex((file) => file.file === target)
  })

  const openFile = createMemo(() => {
    const index = openFileIndex()
    return index === -1 ? undefined : files()[index]
  })

  const openFileDiff = (file: DisplayFileDiff) => {
    const index = files().findIndex((candidate) => candidate.file === file.file)
    if (index !== -1) setSelectedIndex(index)
    setOpenFilePath(file.file)
    if (props.panel.presentation === "panel") {
      expandedForDiff = true
      props.panel.toggleFullscreen()
    }
    props.panel.focus()
  }

  const backToList = () => {
    setOpenFilePath(undefined)
    if (expandedForDiff && props.panel.presentation === "fullscreen") {
      props.panel.toggleFullscreen()
    }
    expandedForDiff = false
    props.panel.focus()
  }

  const stepFile = (delta: number) => {
    const list = files()
    if (list.length <= 1) return
    const current = openFileIndex()
    if (current === -1) return
    const next = clampIndex(current + delta, list.length)
    if (next === current) return
    setSelectedIndex(next)
    setOpenFilePath(list[next].file)
  }

  const compareFile = async (file: DisplayFileDiff, openAfter: boolean) => {
    const candidates = counterpartCandidates(file, files())
    if (candidates.length === 0) {
      context.ui.toast.show({
        title: "No file to compare",
        message:
          file.status === "added"
            ? "There are no unpaired deleted files in this session."
            : "There are no unpaired added files in this session.",
        variant: "info",
      })
      return
    }

    const picked =
      candidates.length === 1
        ? candidates[0].file
        : await context.ui.dialog.select({
            title:
              file.status === "added"
                ? `Compare ${file.file} with deleted file`
                : `Compare ${file.file} with added file`,
            options: candidates.map((candidate) => ({
              title: candidate.file,
              value: candidate.file,
              description:
                candidate.status === "deleted" ? `-${candidate.deletions} lines` : `+${candidate.additions} lines`,
            })),
          })

    if (!picked) {
      props.panel.focus()
      return
    }

    const deletedPath = file.status === "deleted" ? file.file : picked
    const addedPath = file.status === "added" ? file.file : picked
    props.store.pair(props.panel.sessionID, deletedPath, addedPath)

    const nextList = files()
    const pairedIndex = nextList.findIndex((candidate) => candidate.file === addedPath)
    if (pairedIndex !== -1) setSelectedIndex(pairedIndex)
    if (openAfter) setOpenFilePath(addedPath)
    props.panel.focus()
  }

  const unpairFile = (file: DisplayFileDiff, stayInDiff: boolean) => {
    if (file.status !== "renamed" || !file.previousFile) return
    props.store.unpair(props.panel.sessionID, file.previousFile, file.file)
    if (stayInDiff) {
      setOpenFilePath(file.file)
    }
    props.panel.focus()
  }

  const toggleFullscreenManual = () => {
    expandedForDiff = false
    props.panel.toggleFullscreen()
  }

  const refresh = () => void props.store.load(props.panel.sessionID)
  const cycleSource = () => props.store.cycleSource(props.panel.sessionID)

  return (
    <Show
      when={openFile()}
      fallback={
        <FileListView
          panel={props.panel}
          entry={entry()}
          files={files()}
          selectedIndex={selectedIndex()}
          onSelectIndex={setSelectedIndex}
          onOpenFile={openFileDiff}
          onCompareFile={(file) => void compareFile(file, false)}
          onUnpairFile={(file) => unpairFile(file, false)}
          onCycleSource={cycleSource}
          onRefresh={refresh}
        />
      }
    >
      {(file) => (
        <FullDiffView
          panel={props.panel}
          file={file()}
          fileIndex={Math.max(0, openFileIndex())}
          fileCount={files().length}
          canCompare={counterpartCandidates(file(), files()).length > 0}
          viewMode={viewMode()}
          diffScope={diffScope()}
          onBack={backToList}
          onStepFile={stepFile}
          onCompare={() => void compareFile(file(), true)}
          onUnpair={() => unpairFile(file(), true)}
          onToggleViewMode={() => setViewMode((mode) => (mode === "unified" ? "split" : "unified"))}
          onToggleDiffScope={() => setDiffScope((scope) => (scope === "full" ? "hunks" : "full"))}
          onToggleFullscreen={toggleFullscreenManual}
          onRefresh={refresh}
        />
      )}
    </Show>
  )
}

export default Plugin.define({
  id: PLUGIN_ID,
  setup(context) {
    const store = createDiffStore(context)

    const togglePanel = () => {
      const current = context.ui.panel.current()
      if (current?.name === PANEL_NAME) {
        context.ui.panel.close()
        return
      }
      const opened = context.ui.panel.open(PANEL_NAME, { presentation: "panel" })
      if (!opened) {
        context.ui.toast.show({
          title: "Changed files",
          message: "Open a session to view changed files.",
          variant: "info",
        })
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "session_diff.toggle",
          title: "Toggle changed files panel",
          group: "Session Diff",
          palette: true,
          slash: { name: "changes", aliases: ["session-diff"] },
          run: togglePanel,
        },
      ],
    }))

    const unslotSidebar = context.ui.slot({
      prepend: "sidebar.content",
      render: (input) => <SidebarChangedFiles store={store} sessionID={input.sessionID} />,
    })

    const unslotPanel = context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL_NAME}>
          <DiffPanel panel={panel} store={store} />
        </Show>
      ),
    })

    return () => {
      unslotSidebar()
      unslotPanel()
      store.dispose()
    }
  },
})
