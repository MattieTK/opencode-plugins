/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { createMemo, Show } from "solid-js"
import {
  parseClefMessage,
  pendingPermissions,
  selectActivePermission,
  severityFor,
  type PermissionRequestLike,
} from "./banner.ts"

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

export default Plugin.define({
  id: "clef-guard.tui",
  setup(context) {
    return context.ui.slot({
      append: "session.composer.top",
      render: (input) => <ClefNoticeBanner sessionID={input.sessionID} />,
    })
  },
})
