import { Plugin } from "@opencode/plugin"
import { createApprovalStore } from "./approvals.ts"
import { classify } from "./clef.ts"
import { DEFAULT_ASK_THRESHOLD, parseConfig } from "./config.ts"
import { createGuard, watchApprovals, type PermissionEvent } from "./guard.ts"
import { ClefGuardRpc, type SessionSnapshot } from "./rpc.ts"
import { createSessionState } from "./session-state.ts"

const toRpcSnapshot = (snapshot: SessionSnapshot): Record<string, unknown> => ({
  sessionID: snapshot.sessionID,
  askThreshold: snapshot.askThreshold,
  defaultAskThreshold: snapshot.defaultAskThreshold,
  ...(snapshot.denyThreshold !== undefined ? { denyThreshold: snapshot.denyThreshold } : {}),
  overridden: snapshot.overridden,
  sampleCount: snapshot.sampleCount,
  windowSize: snapshot.windowSize,
  ...(snapshot.recentAverage !== undefined ? { recentAverage: snapshot.recentAverage } : {}),
  configured: snapshot.configured,
})

export default Plugin.define({
  id: "clef-guard",
  async setup(ctx) {
    const config = parseConfig(ctx.options, process.env)
    if (!config.ok) console.error(`[clef-guard] ${config.error}; judged actions will ask for approval`)
    else if (!config.config.credentials) {
      console.error("[clef-guard] CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN is not set; judged actions will ask")
    }

    let emitUpdate: ((snapshot: SessionSnapshot) => void) | undefined

    const sessionState = createSessionState({
      defaultAskThreshold: config.ok ? config.config.defaultThresholds.askThreshold : DEFAULT_ASK_THRESHOLD,
      denyThreshold: config.ok ? config.config.defaultThresholds.denyThreshold : undefined,
      configured: config.ok && Boolean(config.config.credentials),
      lookupParent: async (sessionID) => {
        const session = await ctx.session.get({ sessionID })
        return session.parentID
      },
      onUpdate: (snapshots) => {
        for (const snapshot of snapshots) emitUpdate?.(snapshot)
      },
    })

    const rpcRegistration = await ctx.rpc.register(ClefGuardRpc, {
      getState: async (input) => {
        const { sessionID } = input as { sessionID: string }
        return toRpcSnapshot(await sessionState.getSnapshot(sessionID))
      },
      setAskThreshold: async (input, context) => {
        const { sessionID, askThreshold } = input as { sessionID: string; askThreshold: number }
        if (!Number.isFinite(askThreshold) || askThreshold < 0 || askThreshold > 1) {
          return context.error("invalid_threshold", "askThreshold must be a number between 0 and 1", { askThreshold })
        }
        return toRpcSnapshot(await sessionState.setAskThreshold(sessionID, askThreshold))
      },
      resetAskThreshold: async (input) => {
        const { sessionID } = input as { sessionID: string }
        return toRpcSnapshot(await sessionState.resetAskThreshold(sessionID))
      },
    })

    emitUpdate = (snapshot) => {
      void rpcRegistration.events.emit("updated", toRpcSnapshot(snapshot)).catch((error) => {
        console.error("[clef-guard] failed to emit session state update:", error)
      })
    }

    const approvals = createApprovalStore(ctx.storage, ctx.location.project.id)
    const guard = createGuard({
      config,
      directory: ctx.location.directory,
      approvals,
      sessionState,
      classify: (request) =>
        config.ok && config.config.credentials
          ? classify(request, { ...config.config, credentials: config.config.credentials })
          : Promise.reject(new Error("Clef is not configured")),
      onError: (error) => console.error("[clef-guard] assessment failed:", error),
    })

    const registration = await ctx.permission.hook("evaluate", guard)

    const controller = new AbortController()
    const stream = ctx.event.subscribe({
      types: ["permission.asked", "permission.replied", "session.created", "session.deleted"],
      signal: controller.signal,
    })

    const permissionEvents = (async function* (): AsyncIterable<PermissionEvent> {
      for await (const event of stream) {
        if (event.type === "session.created") {
          sessionState.setParent(event.data.sessionID, event.data.parentID)
          continue
        }
        if (event.type === "session.deleted") {
          sessionState.deleteSession(event.data.sessionID)
          continue
        }
        yield event as PermissionEvent
      }
    })()

    void watchApprovals(permissionEvents, approvals, ctx.location.project.directory).catch((error) => {
      if (!controller.signal.aborted) console.error("[clef-guard] approval watcher stopped:", error)
    })

    return async () => {
      emitUpdate = undefined
      controller.abort()
      await registration.dispose()
      await rpcRegistration.dispose()
    }
  },
})
