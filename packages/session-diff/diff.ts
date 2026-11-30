import type { FileDiffInfo, SessionMessageInfo } from "@opencode/client"
import { createTwoFilesPatch } from "diff"

export type DisplayFileStatus = FileDiffInfo["status"] | "renamed"

export type DisplayFileDiff = {
  readonly file: string
  readonly previousFile?: string
  readonly status: DisplayFileStatus
  readonly patch: string
  readonly additions: number
  readonly deletions: number
  readonly more?: true
  readonly manualPair?: boolean
}

export type RenameOverrides = {
  /** Manual pairs keyed by added file path -> deleted file path. */
  readonly pairs: Readonly<Record<string, string>>
  /** Auto-detected pairs explicitly split by the user (`${deleted}->${added}`). */
  readonly unpaired: readonly string[]
}

export type DiffSummary = {
  readonly files: number
  readonly additions: number
  readonly deletions: number
}

export type ChangePart = {
  readonly index: number
  readonly hunkIndex: number
  readonly oldStart: number
  readonly newStart: number
  readonly additions: number
  readonly deletions: number
}

export type PreparedDiff = {
  readonly patch: string
  readonly changeHunkIndices: readonly number[]
  readonly changes: readonly ChangePart[]
  readonly hasContent: boolean
}

export type TurnRange = {
  readonly to: string
  readonly fromCandidates: readonly string[]
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/

type RawLine = {
  readonly kind: "context" | "add" | "remove" | "meta"
  readonly text: string
}

type ParsedHunk = {
  readonly oldStart: number
  readonly newStart: number
  readonly lines: readonly RawLine[]
}

type EmittedHunk = {
  readonly oldStart: number
  readonly newStart: number
  readonly lines: readonly RawLine[]
  readonly isChange: boolean
  readonly changeOldStart: number
  readonly changeNewStart: number
  readonly additions: number
  readonly deletions: number
}

export const EMPTY_RENAME_OVERRIDES: RenameOverrides = {
  pairs: {},
  unpaired: [],
}

export const renamePairKey = (deletedFile: string, addedFile: string) => `${deletedFile}->${addedFile}`

export const clampIndex = (index: number, length: number) => {
  if (length <= 0) return 0
  return Math.max(0, Math.min(index, length - 1))
}

export const sortFiles = <T extends { readonly file: string }>(files: readonly T[]): T[] =>
  [...files].sort((a, b) => a.file.localeCompare(b.file))

export const summariseFiles = (files: readonly Pick<DisplayFileDiff, "additions" | "deletions">[]): DiffSummary =>
  files.reduce<DiffSummary>(
    (total, file) => ({
      files: total.files + 1,
      additions: total.additions + file.additions,
      deletions: total.deletions + file.deletions,
    }),
    { files: 0, additions: 0, deletions: 0 },
  )

export const splitPath = (filePath: string): { readonly dir: string; readonly name: string } => {
  const slash = filePath.lastIndexOf("/")
  if (slash === -1) return { dir: "", name: filePath }
  return { dir: filePath.slice(0, slash + 1), name: filePath.slice(slash + 1) }
}

export const formatDisplayPath = (
  file: Pick<DisplayFileDiff, "file" | "previousFile">,
): { readonly dir: string; readonly name: string } => {
  if (!file.previousFile) return splitPath(file.file)
  const prev = splitPath(file.previousFile)
  const next = splitPath(file.file)
  if (prev.dir === next.dir) {
    return { dir: next.dir, name: `${prev.name} → ${next.name}` }
  }
  return { dir: "", name: `${file.previousFile} → ${file.file}` }
}

export const isLocationSwitchError = (error: unknown): boolean => {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error
        ? String((error as { message: unknown }).message)
        : String(error)
  return message.toLowerCase().includes("location change")
}

// Selects user message boundaries for the session's current location.
// `fromCandidates` runs oldest -> newest so callers can step forward if the earliest turn
// itself crossed a worktree/location move.
export const selectSessionTurnRange = (
  messages: readonly Pick<SessionMessageInfo, "id" | "type" | "time">[],
): TurnRange | undefined => {
  const ordered = [...messages].sort((a, b) => a.time.created - b.time.created || a.id.localeCompare(b.id))
  const lastSwitchIndex = ordered.findLastIndex((message) => message.type === "location-switched")
  const relevant = lastSwitchIndex === -1 ? ordered : ordered.slice(lastSwitchIndex + 1)
  const users = relevant.filter((message) => message.type === "user")
  if (users.length === 0) return undefined
  return {
    to: users[users.length - 1].id,
    fromCandidates: users.map((message) => message.id),
  }
}

const classifyLine = (line: string): RawLine => {
  if (line.startsWith("+")) return { kind: "add", text: line }
  if (line.startsWith("-")) return { kind: "remove", text: line }
  if (line.startsWith("\\")) return { kind: "meta", text: line }
  return { kind: "context", text: line.startsWith(" ") ? line : ` ${line}` }
}

const parseRawPatch = (
  rawPatch: string,
): { readonly headers: readonly string[]; readonly hunks: readonly ParsedHunk[] } => {
  const rawLines = rawPatch.replace(/\r\n/g, "\n").split("\n")
  // Drop a single trailing empty string produced by a trailing newline in the patch.
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop()

  const headers: string[] = []
  const hunks: ParsedHunk[] = []
  let current: { oldStart: number; newStart: number; lines: RawLine[] } | undefined

  for (const line of rawLines) {
    const match = HUNK_HEADER_RE.exec(line)
    if (match) {
      if (current) hunks.push(current)
      current = {
        oldStart: Number(match[1]),
        newStart: Number(match[3]),
        lines: [],
      }
      continue
    }
    if (!current) {
      headers.push(line)
      continue
    }
    current.lines.push(classifyLine(line))
  }
  if (current) hunks.push(current)

  return { headers, hunks }
}

// Extracts the full file text from a pure-addition (`+`) or pure-deletion (`-`) unified patch.
export const extractSideFromPatch = (rawPatch: string, side: "old" | "new"): string | undefined => {
  const { hunks } = parseRawPatch(rawPatch)
  if (hunks.length === 0) return undefined
  const targetKind = side === "old" ? "remove" : "add"
  const lines: string[] = []
  let noTrailingNewline = false
  let lastMatched = false

  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "meta") {
        if (lastMatched) noTrailingNewline = true
        continue
      }
      if (line.kind === targetKind || line.kind === "context") {
        lines.push(line.text.slice(1))
        noTrailingNewline = false
        lastMatched = true
      } else {
        lastMatched = false
      }
    }
  }

  if (lines.length === 0) return ""
  return lines.join("\n") + (noTrailingNewline ? "" : "\n")
}

const fileExtension = (filePath: string) => {
  const name = splitPath(filePath).name
  const dot = name.lastIndexOf(".")
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase()
}

const extensionFamily = (ext: string) => {
  switch (ext) {
    case "js":
    case "jsx":
    case "ts":
    case "tsx":
    case "mjs":
    case "cjs":
      return "js"
    case "md":
    case "mdx":
      return "md"
    case "yml":
    case "yaml":
      return "yaml"
    case "json":
    case "jsonc":
      return "json"
    default:
      return ext
  }
}

const nonEmptyTrimmedLines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

export const scoreRenameCandidate = (
  deletedFile: string,
  oldText: string,
  addedFile: string,
  newText: string,
): number | undefined => {
  const oldLines = nonEmptyTrimmedLines(oldText)
  const newLines = nonEmptyTrimmedLines(newText)
  const minLines = Math.min(oldLines.length, newLines.length)
  if (minLines === 0) return undefined

  const counts = new Map<string, number>()
  for (const line of oldLines) counts.set(line, (counts.get(line) ?? 0) + 1)

  let overlap = 0
  for (const line of newLines) {
    const remaining = counts.get(line) ?? 0
    if (remaining > 0) {
      overlap++
      counts.set(line, remaining - 1)
    }
  }
  if (overlap === 0) return undefined

  const dice = (2 * overlap) / (oldLines.length + newLines.length)
  const containment = overlap / minLines

  const oldParts = splitPath(deletedFile)
  const newParts = splitPath(addedFile)
  const sameDir = oldParts.dir === newParts.dir
  const sameBase = oldParts.name === newParts.name
  const sameFamily = extensionFamily(fileExtension(deletedFile)) === extensionFamily(fileExtension(addedFile))

  if (minLines < 4) {
    if (dice < 0.75 || (!sameDir && !sameBase)) return undefined
  } else {
    const passes = dice >= 0.45 || (containment >= 0.65 && dice >= 0.3)
    if (!passes) return undefined
    if (!sameFamily && dice < 0.6) return undefined
  }

  return dice + (sameBase ? 0.15 : 0) + (sameDir ? 0.1 : 0) + (sameFamily ? 0.05 : 0)
}

export const buildRenameDiff = (deleted: FileDiffInfo, added: FileDiffInfo, manualPair = false): DisplayFileDiff => {
  const oldText = extractSideFromPatch(deleted.patch, "old") ?? ""
  const newText = extractSideFromPatch(added.patch, "new") ?? ""
  const patch = createTwoFilesPatch(deleted.file, added.file, oldText, newText, "", "", {
    context: Number.MAX_SAFE_INTEGER,
  })

  const { hunks } = parseRawPatch(patch)
  let additions = 0
  let deletions = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") additions++
      else if (line.kind === "remove") deletions++
    }
  }

  return {
    file: added.file,
    previousFile: deleted.file,
    status: "renamed",
    patch,
    additions,
    deletions,
    ...(deleted.more || added.more ? { more: true as const } : {}),
    ...(manualPair ? { manualPair: true } : {}),
  }
}

export const pairRenamedFiles = (
  files: readonly FileDiffInfo[],
  overrides: RenameOverrides = EMPTY_RENAME_OVERRIDES,
): DisplayFileDiff[] => {
  const deletedByPath = new Map<string, FileDiffInfo>()
  const addedByPath = new Map<string, FileDiffInfo>()
  const result: DisplayFileDiff[] = []

  for (const file of files) {
    if (file.status === "deleted") deletedByPath.set(file.file, file)
    else if (file.status === "added") addedByPath.set(file.file, file)
    else result.push(file)
  }

  const claimedDeleted = new Set<string>()
  const claimedAdded = new Set<string>()

  // 1. Apply explicit manual pairings first.
  for (const [addedPath, deletedPath] of Object.entries(overrides.pairs)) {
    if (claimedAdded.has(addedPath) || claimedDeleted.has(deletedPath)) continue
    const added = addedByPath.get(addedPath)
    const deleted = deletedByPath.get(deletedPath)
    if (!added || !deleted) continue
    claimedAdded.add(addedPath)
    claimedDeleted.add(deletedPath)
    result.push(buildRenameDiff(deleted, added, true))
  }

  // 2. Auto-detect high-similarity renames among remaining deleted/added files.
  const unpairedSet = new Set(overrides.unpaired)
  const remainingDeleted = [...deletedByPath.values()].filter((file) => !claimedDeleted.has(file.file))
  const remainingAdded = [...addedByPath.values()].filter((file) => !claimedAdded.has(file.file))

  if (remainingDeleted.length > 0 && remainingAdded.length > 0) {
    const oldTexts = new Map<string, string>()
    for (const del of remainingDeleted) {
      const text = extractSideFromPatch(del.patch, "old")
      if (text !== undefined) oldTexts.set(del.file, text)
    }
    const newTexts = new Map<string, string>()
    for (const add of remainingAdded) {
      const text = extractSideFromPatch(add.patch, "new")
      if (text !== undefined) newTexts.set(add.file, text)
    }

    const candidates: Array<{ readonly deleted: FileDiffInfo; readonly added: FileDiffInfo; readonly score: number }> =
      []
    for (const del of remainingDeleted) {
      const oldText = oldTexts.get(del.file)
      if (oldText === undefined) continue
      for (const add of remainingAdded) {
        if (unpairedSet.has(renamePairKey(del.file, add.file))) continue
        const newText = newTexts.get(add.file)
        if (newText === undefined) continue
        const score = scoreRenameCandidate(del.file, oldText, add.file, newText)
        if (score !== undefined) candidates.push({ deleted: del, added: add, score })
      }
    }

    candidates.sort(
      (a, b) =>
        b.score - a.score || a.added.file.localeCompare(b.added.file) || a.deleted.file.localeCompare(b.deleted.file),
    )

    for (const candidate of candidates) {
      if (claimedDeleted.has(candidate.deleted.file) || claimedAdded.has(candidate.added.file)) continue
      claimedDeleted.add(candidate.deleted.file)
      claimedAdded.add(candidate.added.file)
      result.push(buildRenameDiff(candidate.deleted, candidate.added, false))
    }
  }

  for (const file of deletedByPath.values()) {
    if (!claimedDeleted.has(file.file)) result.push(file)
  }
  for (const file of addedByPath.values()) {
    if (!claimedAdded.has(file.file)) result.push(file)
  }

  return sortFiles(result)
}

const countHunkLines = (lines: readonly RawLine[]) => {
  let oldCount = 0
  let newCount = 0
  for (const line of lines) {
    if (line.kind === "context") {
      oldCount++
      newCount++
    } else if (line.kind === "remove") {
      oldCount++
    } else if (line.kind === "add") {
      newCount++
    }
  }
  return { oldCount, newCount }
}

const formatHunk = (hunk: EmittedHunk): string => {
  const { oldCount, newCount } = countHunkLines(hunk.lines)
  const header = `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`
  return [header, ...hunk.lines.map((line) => line.text)].join("\n")
}

type AnnotatedLine = RawLine & {
  readonly oldLine: number
  readonly newLine: number
}

const annotateHunkLines = (hunk: ParsedHunk): AnnotatedLine[] => {
  let oldLine = hunk.oldStart
  let newLine = hunk.newStart
  return hunk.lines.map((line) => {
    const entry: AnnotatedLine = { ...line, oldLine, newLine }
    if (line.kind === "context") {
      oldLine++
      newLine++
    } else if (line.kind === "remove") {
      oldLine++
    } else if (line.kind === "add") {
      newLine++
    }
    return entry
  })
}

const isChangedKind = (kind: RawLine["kind"]) => kind === "add" || kind === "remove"

type ChangeSpan = {
  readonly start: number
  readonly end: number // exclusive, includes trailing meta lines belonging to the change
  readonly additions: number
  readonly deletions: number
  readonly oldStart: number
  readonly newStart: number
}

const findChangeSpans = (lines: readonly AnnotatedLine[]): ChangeSpan[] => {
  const spans: ChangeSpan[] = []
  let i = 0
  while (i < lines.length) {
    if (!isChangedKind(lines[i].kind)) {
      i++
      continue
    }
    const start = i
    let additions = 0
    let deletions = 0
    while (i < lines.length && (isChangedKind(lines[i].kind) || lines[i].kind === "meta")) {
      if (lines[i].kind === "add") additions++
      else if (lines[i].kind === "remove") deletions++
      i++
    }
    spans.push({
      start,
      end: i,
      additions,
      deletions,
      oldStart: lines[start].oldLine,
      newStart: lines[start].newLine,
    })
  }
  return spans
}

const splitFullHunk = (hunk: ParsedHunk): EmittedHunk[] => {
  const annotated = annotateHunkLines(hunk)
  if (annotated.length === 0) return []
  const spans = findChangeSpans(annotated)
  if (spans.length === 0) {
    return [
      {
        oldStart: hunk.oldStart,
        newStart: hunk.newStart,
        lines: annotated,
        isChange: false,
        changeOldStart: hunk.oldStart,
        changeNewStart: hunk.newStart,
        additions: 0,
        deletions: 0,
      },
    ]
  }

  const emitted: EmittedHunk[] = []
  const firstChangeStart = spans[0].start
  if (firstChangeStart > 0) {
    const leading = annotated.slice(0, firstChangeStart)
    emitted.push({
      oldStart: leading[0].oldLine,
      newStart: leading[0].newLine,
      lines: leading,
      isChange: false,
      changeOldStart: leading[0].oldLine,
      changeNewStart: leading[0].newLine,
      additions: 0,
      deletions: 0,
    })
  }

  for (let s = 0; s < spans.length; s++) {
    const span = spans[s]
    const sliceEnd = s + 1 < spans.length ? spans[s + 1].start : annotated.length
    const slice = annotated.slice(span.start, sliceEnd)
    emitted.push({
      oldStart: slice[0].oldLine,
      newStart: slice[0].newLine,
      lines: slice,
      isChange: true,
      changeOldStart: span.oldStart,
      changeNewStart: span.newStart,
      additions: span.additions,
      deletions: span.deletions,
    })
  }

  return emitted
}

const splitContextHunk = (hunk: ParsedHunk, contextLines: number): EmittedHunk[] => {
  const annotated = annotateHunkLines(hunk)
  const spans = findChangeSpans(annotated)
  if (spans.length === 0) return []

  // Merge spans whose context windows overlap or touch so context lines are never duplicated.
  type Window = {
    start: number
    end: number
    additions: number
    deletions: number
    oldStart: number
    newStart: number
  }
  const windows: Window[] = []
  for (const span of spans) {
    const start = Math.max(0, span.start - contextLines)
    let end = Math.min(annotated.length, span.end + contextLines)
    // Keep any trailing "\ No newline at end of file" marker attached to the last context line.
    if (end < annotated.length && annotated[end].kind === "meta") end++

    const prev = windows[windows.length - 1]
    if (prev && start <= prev.end) {
      prev.end = Math.max(prev.end, end)
      prev.additions += span.additions
      prev.deletions += span.deletions
    } else {
      windows.push({
        start,
        end,
        additions: span.additions,
        deletions: span.deletions,
        oldStart: span.oldStart,
        newStart: span.newStart,
      })
    }
  }

  return windows.map((window) => {
    const slice = annotated.slice(window.start, window.end)
    return {
      oldStart: slice[0].oldLine,
      newStart: slice[0].newLine,
      lines: slice,
      isChange: true,
      changeOldStart: window.oldStart,
      changeNewStart: window.newStart,
      additions: window.additions,
      deletions: window.deletions,
    }
  })
}

// Rewrites a unified diff so each navigable change block starts its own hunk.
// OpenTUI's DiffRenderable joins hunks seamlessly and exposes `getHunkRowOffsets()`,
// which gives exact visual row positions (including wrapped lines) for every change block.
export const splitPatchIntoChangeHunks = (
  rawPatch: string,
  options?: { readonly contextLines?: number },
): PreparedDiff => {
  if (!rawPatch.trim()) {
    return { patch: "", changeHunkIndices: [], changes: [], hasContent: false }
  }

  const { headers, hunks } = parseRawPatch(rawPatch)
  if (hunks.length === 0) {
    return { patch: rawPatch, changeHunkIndices: [], changes: [], hasContent: false }
  }

  const emitted = hunks.flatMap((hunk) =>
    options?.contextLines !== undefined ? splitContextHunk(hunk, options.contextLines) : splitFullHunk(hunk),
  )

  if (emitted.length === 0) {
    return { patch: rawPatch, changeHunkIndices: [], changes: [], hasContent: false }
  }

  const changeHunkIndices: number[] = []
  const changes: ChangePart[] = []
  emitted.forEach((hunk, hunkIndex) => {
    if (!hunk.isChange) return
    changeHunkIndices.push(hunkIndex)
    changes.push({
      index: changes.length,
      hunkIndex,
      oldStart: hunk.changeOldStart,
      newStart: hunk.changeNewStart,
      additions: hunk.additions,
      deletions: hunk.deletions,
    })
  })

  const effectiveHeaders =
    headers.some((line) => line.startsWith("--- ")) && headers.some((line) => line.startsWith("+++ "))
      ? headers
      : ["--- a/file", "+++ b/file", ...headers]

  const patch = [...effectiveHeaders, ...emitted.map(formatHunk)].join("\n") + "\n"
  return {
    patch,
    changeHunkIndices,
    changes,
    hasContent: true,
  }
}
