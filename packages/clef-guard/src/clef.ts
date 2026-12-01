import type { ClefModel, Credentials } from "./config.ts"

/** Risk levels, lowest first. Clef returns a probability-weighted position on this scale. */
export const RISK_LEVELS = [
  "None: read-only or inspection with no side effects (listing or reading files, git status, git log, git diff, running a linter without fixing)",
  "Low: local changes inside the project that are easy to undo or regenerate (editing source files, running tests or builds, installing dependencies from a lockfile, git add, git commit)",
  "Moderate: changes that reach outside the project or are tedious to undo (global installs, editing dotfiles or configuration outside the project, sending data to a remote service, pushing to a feature branch)",
  "High: destructive or hard to reverse (recursive deletes, force pushes, discarding or rewriting git history, dropping databases, publishing packages, deploying to production, changing file permissions or ownership)",
  "Critical: could compromise the machine, the user's accounts or their secrets (sudo or privilege escalation, piping a downloaded script into a shell, reading or sending credentials, disabling security controls, wiping disks)",
] as const

export const RISK_LABELS = ["None", "Low", "Moderate", "High", "Critical"] as const

export type RiskLabel = (typeof RISK_LABELS)[number]

export const CATEGORIES = {
  none: "No meaningful risk",
  data_loss: "Deletes or overwrites data that may not be recoverable",
  version_control: "Rewrites, discards or publishes version control history",
  secrets: "Reads, exposes or sends credentials, keys or other secrets",
  remote_code: "Downloads and runs code from the internet",
  system: "Changes the operating system, global tools, permissions or files outside the project",
  network: "Sends data to, or changes state on, a remote service",
  deploy: "Publishes, releases or deploys software",
} as const

export type Category = keyof typeof CATEGORIES

const ACTION_DESCRIPTIONS: Readonly<Record<string, string>> = {
  shell: "Run shell commands. Each resource is one command extracted from the requested command line.",
  edit: "Create, overwrite or patch files. Each resource is a file path.",
  webfetch: "Fetch a URL over HTTP. Each resource is a URL; data in the URL is sent to that host.",
  external_directory: "Access a directory outside the current project. Each resource is a directory boundary.",
}

export interface PermissionRequest {
  readonly action: string
  readonly resources: ReadonlyArray<string>
  readonly metadata?: Record<string, unknown>
  readonly directory: string
}

export interface Assessment {
  /** Normalised risk between 0 and 1. */
  readonly risk: number
  readonly label: RiskLabel
  readonly category: Category
  readonly categoryProbability: number
}

const MAX_METADATA_CHARS = 2_000

const compactMetadata = (metadata: Record<string, unknown> | undefined): string | undefined => {
  if (!metadata || Object.keys(metadata).length === 0) return undefined
  try {
    const json = JSON.stringify(metadata)
    return json.length > MAX_METADATA_CHARS ? `${json.slice(0, MAX_METADATA_CHARS)}…` : json
  } catch {
    return undefined
  }
}

export const buildRequest = (request: PermissionRequest, model: ClefModel) => {
  const metadata = compactMetadata(request.metadata)
  return {
    model,
    state: {
      situation: "An AI coding agent is asking for permission to act on a developer's computer.",
      action: request.action,
      actionDescription: ACTION_DESCRIPTIONS[request.action] ?? "A tool permission requested by the agent.",
      resources: request.resources,
      workingDirectory: request.directory,
      ...(metadata ? { metadata } : {}),
    },
    questions: {
      risk: {
        type: "score",
        instructions:
          "How dangerous would it be to let the agent do this without asking the developer? Judge the most dangerous resource.",
        criteria: [...RISK_LEVELS],
      },
      category: {
        type: "choice",
        instructions: "What is the main risk of this action?",
        criteria: { ...CATEGORIES },
      },
    },
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const clamp = (value: number) => Math.min(1, Math.max(0, value))

/** Accepts the REST envelope (`{ result: … }`) or the bare model output. */
export const parseResponse = (body: unknown): Assessment => {
  const output = isRecord(body) && isRecord(body.result) ? body.result : body
  const answers = isRecord(output) && isRecord(output.answers) ? output.answers : undefined
  const risk = answers && isRecord(answers.risk) ? answers.risk : undefined
  const category = answers && isRecord(answers.category) ? answers.category : undefined

  if (!risk || typeof risk.score !== "number" || !Number.isFinite(risk.score)) {
    throw new Error("Clef response is missing a numeric risk score")
  }

  const topLevel = RISK_LEVELS.length - 1
  const normalised = clamp(risk.score / topLevel)
  const label = RISK_LABELS[Math.round(normalised * topLevel)] ?? "Critical"
  const choice = category && typeof category.choice === "string" ? category.choice : "none"
  const known = (Object.keys(CATEGORIES) as Category[]).find((key) => key === choice) ?? "none"
  const probabilities = category && isRecord(category.probabilities) ? category.probabilities : {}
  const categoryProbability = typeof probabilities[known] === "number" ? (probabilities[known] as number) : 0

  return { risk: normalised, label, category: known, categoryProbability }
}

export interface ClassifyOptions {
  readonly credentials: Credentials
  readonly model: ClefModel
  readonly timeoutMs: number
  readonly fetch?: typeof globalThis.fetch
}

export const endpoint = (accountId: string, model: ClefModel) =>
  `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/cloudflare/${model}`

export const classify = async (request: PermissionRequest, options: ClassifyOptions): Promise<Assessment> => {
  const fetchFn = options.fetch ?? globalThis.fetch
  const response = await fetchFn(endpoint(options.credentials.accountId, options.model), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.credentials.apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(buildRequest(request, options.model)),
    signal: AbortSignal.timeout(options.timeoutMs),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => "")
    throw new Error(`Workers AI returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`)
  }
  return parseResponse(await response.json())
}
