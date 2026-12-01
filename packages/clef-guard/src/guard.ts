import type { ApprovalStore } from "./approvals.ts"
import { createMemo } from "./cache.ts"
import type { Assessment, PermissionRequest } from "./clef.ts"
import { DEFAULT_ACTIONS, type ConfigResult, type Thresholds } from "./config.ts"
import { atLeast, decide, MESSAGE_PREFIX, unavailable, type Effect } from "./decide.ts"
import type { SessionState } from "./session-state.ts"

/** The mutable fields of OpenCode's `PermissionEvaluation` that the guard reads and writes. */
export interface Evaluation {
  readonly sessionID?: string
  readonly action: string
  readonly resources: ReadonlyArray<string>
  readonly metadata?: Record<string, unknown>
  effect: Effect
  message?: string
}

export interface GuardDependencies {
  readonly config: ConfigResult
  readonly directory: string
  readonly approvals: ApprovalStore
  readonly sessionState?: SessionState
  readonly classify: (request: PermissionRequest) => Promise<Assessment>
  readonly onError?: (error: unknown) => void
}

const errorMessage = (error: unknown) => {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "Clef timed out"
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * OpenCode asks for `external_directory` `*` when its shell scanner cannot analyse a command
 * (for example `eval`). Only the user or an explicit rule should grant that, so the guard never
 * relaxes it below what OpenCode decided.
 */
const floorFor = (evaluation: Evaluation): Effect =>
  evaluation.action === "external_directory" && evaluation.resources.includes("*") ? evaluation.effect : "allow"

const apply = (evaluation: Evaluation, effect: Effect, message: string | undefined) => {
  const final = atLeast(effect, floorFor(evaluation))
  evaluation.effect = final
  if (final !== "allow" && message) evaluation.message = message
}

export const createGuard = ({ config, directory, approvals, sessionState, classify, onError }: GuardDependencies) => {
  const memo = createMemo<Assessment>(config.ok ? config.config.cacheSize : 1)

  if (!config.ok) {
    const fallback = unavailable(`invalid plugin options: ${config.error}`)
    const actions = new Set<string>(DEFAULT_ACTIONS)
    return async (evaluation: Evaluation) => {
      if (actions.has(evaluation.action)) apply(evaluation, fallback.effect, fallback.message)
    }
  }

  const { actions, credentials } = config.config

  return async (evaluation: Evaluation) => {
    const thresholds: Thresholds | undefined = actions[evaluation.action]
    if (!thresholds || evaluation.resources.length === 0) return

    if (!credentials) {
      const fallback = unavailable("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are not set")
      apply(evaluation, fallback.effect, fallback.message)
      return
    }

    const request: PermissionRequest = {
      action: evaluation.action,
      resources: evaluation.resources,
      metadata: evaluation.metadata,
      directory,
    }
    const key = JSON.stringify([evaluation.action, evaluation.resources])

    try {
      const [assessment, approved, sessionAskThreshold] = await Promise.all([
        memo(key, () => classify(request)),
        approvals.isApproved(evaluation.action, evaluation.resources),
        evaluation.sessionID && sessionState ? sessionState.resolveAskThreshold(evaluation.sessionID) : undefined,
      ])
      const effectiveThresholds: Thresholds =
        sessionAskThreshold !== undefined ? { ...thresholds, askThreshold: sessionAskThreshold } : thresholds
      const decision = decide({ assessment, thresholds: effectiveThresholds, approved })
      apply(evaluation, decision.effect, decision.message)
      if (evaluation.sessionID && sessionState) {
        await sessionState.recordScore(evaluation.sessionID, assessment.risk)
      }
    } catch (error) {
      onError?.(error)
      const fallback = unavailable(errorMessage(error))
      apply(evaluation, fallback.effect, fallback.message)
    }
  }
}

interface AskedEvent {
  readonly type: "permission.asked"
  readonly location?: { readonly directory: string }
  readonly data: {
    readonly id: string
    readonly action: string
    readonly resources: ReadonlyArray<string>
    readonly save?: ReadonlyArray<string>
    readonly message?: string
  }
}

interface RepliedEvent {
  readonly type: "permission.replied"
  readonly data: { readonly requestID: string; readonly reply: "once" | "always" | "reject" }
}

export type PermissionEvent = AskedEvent | RepliedEvent

const within = (directory: string, root: string) =>
  directory === root || directory.startsWith(root.endsWith("/") ? root : `${root}/`)

/**
 * Records "Allow always" replies to prompts raised by this plugin. Uses the patterns OpenCode
 * proposed for saving (for example `git push *`), falling back to the exact resources.
 */
export const watchApprovals = async (
  events: AsyncIterable<PermissionEvent>,
  approvals: ApprovalStore,
  projectDirectory: string,
) => {
  const pending = new Map<string, { action: string; patterns: ReadonlyArray<string> }>()
  for await (const event of events) {
    if (event.type === "permission.asked") {
      const { data, location } = event
      if (!data.message?.startsWith(MESSAGE_PREFIX)) continue
      if (location && !within(location.directory, projectDirectory)) continue
      pending.set(data.id, {
        action: data.action,
        patterns: data.save && data.save.length > 0 ? data.save : data.resources,
      })
      continue
    }
    const request = pending.get(event.data.requestID)
    if (!request) continue
    pending.delete(event.data.requestID)
    if (event.data.reply === "always") await approvals.approve(request.action, request.patterns)
  }
}
