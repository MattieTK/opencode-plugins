import { Rpc } from "@opencode/plugin/rpc"

export interface SessionSnapshot {
  readonly sessionID: string
  readonly askThreshold: number
  readonly defaultAskThreshold: number
  readonly denyThreshold?: number
  readonly overridden: boolean
  readonly sampleCount: number
  readonly windowSize: number
  /** Mean risk of the most recent `windowSize` judged actions, present once `sampleCount >= windowSize`. */
  readonly recentAverage?: number
  readonly configured: boolean
}

const SNAPSHOT_SCHEMA = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    askThreshold: { type: "number" },
    defaultAskThreshold: { type: "number" },
    denyThreshold: { type: "number" },
    overridden: { type: "boolean" },
    sampleCount: { type: "number" },
    windowSize: { type: "number" },
    recentAverage: { type: "number" },
    configured: { type: "boolean" },
  },
  required: [
    "sessionID",
    "askThreshold",
    "defaultAskThreshold",
    "overridden",
    "sampleCount",
    "windowSize",
    "configured",
  ],
  additionalProperties: false,
} as const

export const ClefGuardRpc = Rpc.define({
  id: "clef-guard",
  methods: {
    getState: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: SNAPSHOT_SCHEMA,
    },
    setAskThreshold: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          askThreshold: { type: "number" },
        },
        required: ["sessionID", "askThreshold"],
        additionalProperties: false,
      },
      output: SNAPSHOT_SCHEMA,
      errors: {
        invalid_threshold: {
          type: "object",
          properties: { askThreshold: { type: "number" } },
          required: ["askThreshold"],
          additionalProperties: false,
        },
      },
    },
    resetAskThreshold: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: SNAPSHOT_SCHEMA,
    },
  },
  events: {
    updated: {
      schema: SNAPSHOT_SCHEMA,
    },
  },
})

export const CLEF_UPDATED_EVENT = `rpc.${ClefGuardRpc.id}.updated` as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)

export const parseSessionSnapshot = (value: unknown): SessionSnapshot | undefined => {
  if (!isRecord(value)) return undefined
  if (
    typeof value.sessionID !== "string" ||
    value.sessionID === "" ||
    !isFiniteNumber(value.askThreshold) ||
    !isFiniteNumber(value.defaultAskThreshold) ||
    typeof value.overridden !== "boolean" ||
    !isFiniteNumber(value.sampleCount) ||
    !isFiniteNumber(value.windowSize) ||
    typeof value.configured !== "boolean"
  ) {
    return undefined
  }
  if (value.denyThreshold !== undefined && !isFiniteNumber(value.denyThreshold)) return undefined
  if (value.recentAverage !== undefined && !isFiniteNumber(value.recentAverage)) return undefined
  return {
    sessionID: value.sessionID,
    askThreshold: value.askThreshold,
    defaultAskThreshold: value.defaultAskThreshold,
    ...(value.denyThreshold !== undefined ? { denyThreshold: value.denyThreshold } : {}),
    overridden: value.overridden,
    sampleCount: value.sampleCount,
    windowSize: value.windowSize,
    ...(value.recentAverage !== undefined ? { recentAverage: value.recentAverage } : {}),
    configured: value.configured,
  }
}
