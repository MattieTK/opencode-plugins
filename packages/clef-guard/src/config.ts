export type ClefModel = "clef" | "clef-flash"

export interface Thresholds {
  /** Normalised risk (0–1) at or above which the user is asked. */
  readonly askThreshold: number
  /** Normalised risk (0–1) at or above which the action is denied. Undefined disables denial. */
  readonly denyThreshold?: number
}

export interface Credentials {
  readonly accountId: string
  readonly apiToken: string
}

export interface Config {
  /** Undefined when credentials are missing; every judged action then falls back to `ask`. */
  readonly credentials?: Credentials
  readonly model: ClefModel
  readonly timeoutMs: number
  readonly cacheSize: number
  /** Base thresholds before per-action or per-session overrides. */
  readonly defaultThresholds: Thresholds
  /** Thresholds per permission action. Actions not listed here are left to OpenCode's rules. */
  readonly actions: Readonly<Record<string, Thresholds>>
}

export type ConfigResult =
  { readonly ok: true; readonly config: Config } | { readonly ok: false; readonly error: string }

export const DEFAULT_ACTIONS = ["shell", "edit", "webfetch", "external_directory"] as const

// 0.4 sits between Low (0.25) and Moderate (0.5) on the risk scale. A threshold exactly on a
// level makes borderline actions flip between asking and not asking.
export const DEFAULT_ASK_THRESHOLD = 0.4

const DEFAULTS = {
  model: "clef",
  askThreshold: DEFAULT_ASK_THRESHOLD,
  timeoutMs: 5_000,
  cacheSize: 500,
} as const

type Options = Readonly<Record<string, unknown>>
type Env = Readonly<Record<string, string | undefined>>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined

const readThreshold = (value: unknown, name: string): number | undefined => {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${name} must be a number between 0 and 1`)
  }
  return value
}

const readPositiveInteger = (value: unknown, name: string, fallback: number): number => {
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
  return value
}

const readModel = (value: unknown): ClefModel => {
  if (value === undefined) return DEFAULTS.model
  if (value === "clef" || value === "clef-flash") return value
  throw new Error(`model must be "clef" or "clef-flash"`)
}

const resolveThresholds = (value: unknown, name: string, base: Thresholds): Thresholds => {
  const overrides = isRecord(value) ? value : {}
  const askThreshold = readThreshold(overrides.askThreshold, `${name}.askThreshold`) ?? base.askThreshold
  // `null` lets a single action turn off a globally configured deny threshold.
  const denyThreshold =
    overrides.denyThreshold === null
      ? undefined
      : (readThreshold(overrides.denyThreshold, `${name}.denyThreshold`) ?? base.denyThreshold)
  if (denyThreshold !== undefined && denyThreshold < askThreshold) {
    throw new Error(`${name}.denyThreshold must be greater than or equal to askThreshold`)
  }
  return { askThreshold, denyThreshold }
}

/**
 * `actions` accepts an array of action names, or an object mapping each action to `true`,
 * `false` (disable), or per-action threshold overrides.
 */
const resolveActions = (value: unknown, base: Thresholds): Record<string, Thresholds> => {
  if (value === undefined) {
    return Object.fromEntries(DEFAULT_ACTIONS.map((action) => [action, base]))
  }
  if (Array.isArray(value)) {
    if (!value.every((action) => typeof action === "string" && action !== "")) {
      throw new Error("actions must contain non-empty action names")
    }
    return Object.fromEntries(value.map((action) => [action, base]))
  }
  if (isRecord(value)) {
    const defaults: Record<string, unknown> = Object.fromEntries(DEFAULT_ACTIONS.map((action) => [action, true]))
    return Object.fromEntries(
      Object.entries({ ...defaults, ...value })
        .filter(([, setting]) => setting !== false)
        .map(([action, setting]) => [action, resolveThresholds(setting, `actions.${action}`, base)]),
    )
  }
  throw new Error("actions must be an array of action names or an object")
}

export const parseConfig = (options: Options, env: Env): ConfigResult => {
  try {
    const base = resolveThresholds(
      {
        askThreshold: options.askThreshold ?? DEFAULTS.askThreshold,
        denyThreshold: options.denyThreshold,
      },
      "options",
      { askThreshold: DEFAULTS.askThreshold },
    )
    const accountId = nonEmpty(options.accountId) ?? nonEmpty(env.CLOUDFLARE_ACCOUNT_ID)
    const apiToken = nonEmpty(options.apiToken) ?? nonEmpty(env.CLOUDFLARE_API_TOKEN)
    return {
      ok: true,
      config: {
        credentials: accountId && apiToken ? { accountId, apiToken } : undefined,
        model: readModel(options.model),
        timeoutMs: readPositiveInteger(options.timeoutMs, "timeoutMs", DEFAULTS.timeoutMs),
        cacheSize: readPositiveInteger(options.cacheSize, "cacheSize", DEFAULTS.cacheSize),
        defaultThresholds: base,
        actions: resolveActions(options.actions, base),
      },
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
