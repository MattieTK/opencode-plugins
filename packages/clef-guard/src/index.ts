import { Plugin } from "@opencode/plugin"
import { createApprovalStore } from "./approvals.ts"
import { classify } from "./clef.ts"
import { parseConfig } from "./config.ts"
import { createGuard, watchApprovals, type PermissionEvent } from "./guard.ts"

export default Plugin.define({
  id: "clef-guard",
  async setup(ctx) {
    const config = parseConfig(ctx.options, process.env)
    if (!config.ok) console.error(`[clef-guard] ${config.error}; judged actions will ask for approval`)
    else if (!config.config.credentials) {
      console.error("[clef-guard] CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN is not set; judged actions will ask")
    }

    const approvals = createApprovalStore(ctx.storage, ctx.location.project.id)
    const guard = createGuard({
      config,
      directory: ctx.location.directory,
      approvals,
      classify: (request) =>
        config.ok && config.config.credentials
          ? classify(request, { ...config.config, credentials: config.config.credentials })
          : Promise.reject(new Error("Clef is not configured")),
      onError: (error) => console.error("[clef-guard] assessment failed:", error),
    })

    const registration = await ctx.permission.hook("evaluate", guard)

    const controller = new AbortController()
    const events = ctx.event.subscribe({
      types: ["permission.asked", "permission.replied"],
      signal: controller.signal,
    }) as AsyncIterable<PermissionEvent>
    void watchApprovals(events, approvals, ctx.location.project.directory).catch((error) => {
      if (!controller.signal.aborted) console.error("[clef-guard] approval watcher stopped:", error)
    })

    return async () => {
      controller.abort()
      await registration.dispose()
    }
  },
})
