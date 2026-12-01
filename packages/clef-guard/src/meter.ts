export type TrackSegmentKind = "filled" | "thumb" | "empty" | "deny"

export interface TrackSegment {
  readonly kind: TrackSegmentKind
  readonly text: string
}

export interface TrackInput {
  readonly askThreshold: number
  readonly denyThreshold?: number
  readonly width: number
}

export type AverageIndicator =
  | {
      readonly ready: false
      readonly label: string
    }
  | {
      readonly ready: true
      readonly column: number
      readonly leadingSpaces: number
      readonly pointerAt: "start" | "end" | "only"
      readonly label: string
      readonly average: number
    }

export interface AverageIndicatorInput {
  readonly recentAverage?: number
  readonly sampleCount: number
  readonly windowSize: number
  readonly width: number
}

export const STEP_SIZE = 0.05

export const clampUnit = (value: number): number => {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

export const roundThreshold = (value: number): number => Math.round(clampUnit(value) * 100) / 100

export const stepThreshold = (current: number, delta: number): number => roundThreshold(clampUnit(current + delta))

export const columnForValue = (value: number, width: number): number => {
  const safeWidth = Math.max(1, Math.trunc(width))
  if (safeWidth <= 1) return 0
  return Math.round(clampUnit(value) * (safeWidth - 1))
}

export const valueForPosition = (offsetX: number, width: number): number => {
  const safeWidth = Math.max(1, Math.trunc(width))
  if (safeWidth <= 1) return 0
  const clamped = Math.max(0, Math.min(safeWidth - 1, offsetX))
  return roundThreshold(clamped / (safeWidth - 1))
}

const GLYPH: Readonly<Record<TrackSegmentKind, string>> = {
  filled: "━",
  thumb: "◆",
  empty: "─",
  deny: "│",
}

export const buildTrack = ({ askThreshold, denyThreshold, width }: TrackInput): TrackSegment[] => {
  const safeWidth = Math.max(2, Math.trunc(width))
  const thumbCol = columnForValue(askThreshold, safeWidth)
  const denyCol = denyThreshold !== undefined ? columnForValue(denyThreshold, safeWidth) : -1

  const segments: TrackSegment[] = []
  let currentKind: TrackSegmentKind | undefined
  let currentText = ""

  const flush = () => {
    if (currentKind && currentText.length > 0) {
      segments.push({ kind: currentKind, text: currentText })
    }
    currentKind = undefined
    currentText = ""
  }

  for (let col = 0; col < safeWidth; col++) {
    let kind: TrackSegmentKind
    if (col === thumbCol) kind = "thumb"
    else if (col === denyCol) kind = "deny"
    else if (col < thumbCol) kind = "filled"
    else kind = "empty"

    if (kind !== currentKind) {
      flush()
      currentKind = kind
    }
    currentText += GLYPH[kind]
  }
  flush()

  return segments
}

export const buildAverageIndicator = ({
  recentAverage,
  sampleCount,
  windowSize,
  width,
}: AverageIndicatorInput): AverageIndicator => {
  const clampedSamples = Math.max(0, Math.min(windowSize, Math.trunc(sampleCount)))
  if (recentAverage === undefined || clampedSamples < windowSize) {
    return {
      ready: false,
      label: `Last ${windowSize} avg · ${clampedSamples}/${windowSize}`,
    }
  }

  const safeWidth = Math.max(2, Math.trunc(width))
  const average = clampUnit(recentAverage)
  const column = columnForValue(average, safeWidth)
  const label = `avg ${average.toFixed(2)}`
  const labelWithSpace = label.length + 1
  const rightSpace = safeWidth - 1 - column
  const leftSpace = column

  if (rightSpace >= labelWithSpace) {
    return {
      ready: true,
      column,
      leadingSpaces: column,
      pointerAt: "start",
      label,
      average,
    }
  }

  if (leftSpace >= labelWithSpace) {
    return {
      ready: true,
      column,
      leadingSpaces: column - labelWithSpace,
      pointerAt: "end",
      label,
      average,
    }
  }

  return {
    ready: true,
    column,
    leadingSpaces: column,
    pointerAt: "only",
    label,
    average,
  }
}
