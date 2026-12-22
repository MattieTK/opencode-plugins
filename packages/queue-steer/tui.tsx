/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { SessionInboxInfo } from "@opencode/client"
import { createMemo, createSignal, For, Show } from "solid-js"

type QueuedUser = Extract<SessionInboxInfo, { type: "user" }>

const isQueuedUser = (item: SessionInboxInfo): item is QueuedUser => item.type === "user" && item.delivery === "queue"

const preview = (text: string) => text.replace(/\s+/g, " ").trim()

const currentSessionID = (context: Context) => {
  const route = context.ui.router.current()
  return route.type === "session" ? route.sessionID : undefined
}

// The main prompt textarea is tagged by OpenCode with `role: "prompt"` traits. Other
// textareas (permission rejections, form answers) are not, so Return and Up keep their
// normal meaning there. These trait values are host internals, so if they change the check
// fails closed and the keys fall back to the built-in behaviour.
type PromptTraits = { role?: string; owner?: string; status?: string; capture?: readonly string[] }
type PromptRenderable = { traits?: PromptTraits; plainText?: string }

const focusedPrompt = (context: Context) => {
  const focused = context.renderer.currentFocusedRenderable as PromptRenderable | null
  const traits = focused?.traits
  if (!focused || !traits || traits.owner !== "opencode" || traits.role !== "prompt") return undefined
  if (traits.status === "SHELL") return undefined
  if (traits.capture?.includes("submit")) return undefined
  return focused
}

// Commands such as /btw that take arguments run from the prompt and cannot be queued.
const isArgumentCommand = (context: Context, text: string) => {
  const name = /^\/(\S+)/.exec(text)?.[1]
  if (!name) return false
  return context.keymap
    .commands()
    .some(
      (command) => command.slash?.arguments && (command.slash.name === name || command.slash.aliases?.includes(name)),
    )
}

const shouldQueue = (context: Context) => {
  const sessionID = currentSessionID(context)
  if (!sessionID) return false
  if (context.data.session.status(sessionID) !== "running") return false
  return focusedPrompt(context) !== undefined
}

// The built-in `session.undo` restores the last user message into the composer. When that
// message is still pending it only cancels it; otherwise it interrupts the agent and reverts
// the session. Only hand Up to it when the message it will pick is definitely still queued.
const lastMessageIsQueued = (context: Context, sessionID: string) => {
  if (context.data.session.get(sessionID)?.revert) return false
  const last = context.data.session.message
    .list(sessionID)
    .findLast((message) => message.type === "user" && message.text.trim() !== "")
  if (!last) return false
  return context.data.session.pending.list(sessionID).some((item) => isQueuedUser(item) && item.id === last.id)
}

const shouldEditQueued = (context: Context) => {
  const sessionID = currentSessionID(context)
  if (!sessionID) return false
  const prompt = focusedPrompt(context)
  if (!prompt || prompt.plainText !== "") return false
  return lastMessageIsQueued(context, sessionID)
}

function QueuedPrompts(props: { sessionID: string }) {
  const context = usePlugin()
  const [steering, setSteering] = createSignal<ReadonlySet<string>>(new Set())
  const queued = createMemo(() => context.data.session.pending.list(props.sessionID).filter(isQueuedUser))

  const steer = async (item: QueuedUser) => {
    if (steering().has(item.id)) return
    setSteering((current) => new Set([...current, item.id]))
    try {
      await context.client.session.inbox.update({
        sessionID: props.sessionID,
        inboxID: item.id,
        delivery: "steer",
      })
    } catch (error) {
      context.ui.toast.show({
        title: "Could not steer prompt",
        message: error instanceof Error ? error.message : String(error),
        variant: "error",
      })
    } finally {
      setSteering((current) => new Set([...current].filter((id) => id !== item.id)))
    }
  }

  return (
    <Show when={queued().length > 0}>
      <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2} marginBottom={1}>
        <For each={queued()}>
          {(item) => <QueuedRow item={item} busy={steering().has(item.id)} onSteer={() => steer(item)} />}
        </For>
      </box>
    </Show>
  )
}

function QueuedRow(props: { item: QueuedUser; busy: boolean; onSteer: () => void }) {
  const context = usePlugin()
  const [hovered, setHovered] = createSignal(false)
  const action = () => context.theme.text.action.secondary

  return (
    <box flexDirection="row" gap={1} width="100%">
      <text fg={context.theme.text.faint} flexShrink={0}>
        ↳
      </text>
      <text fg={context.theme.text.muted} wrapMode="none" truncate flexGrow={1} flexShrink={1} minWidth={0}>
        {preview(props.item.payload.text)}
      </text>
      <box
        flexShrink={0}
        onMouseOver={() => setHovered(true)}
        onMouseOut={() => setHovered(false)}
        onMouseUp={() => props.onSteer()}
      >
        <text fg={props.busy ? context.theme.text.faint : hovered() ? action().hovered : action().base}>
          {props.busy ? "steering…" : "[steer]"}
        </text>
      </box>
    </box>
  )
}

export default Plugin.define({
  id: "queue-steer",
  setup(context) {
    context.keymap.layer(() => ({
      priority: 10,
      commands: [
        {
          id: "queue_steer.submit",
          title: "Queue prompt while the agent is working",
          group: "Prompt",
          bind: "return",
          run: () => {
            if (!shouldQueue(context)) return false
            if (isArgumentCommand(context, focusedPrompt(context)?.plainText ?? "")) return false
            context.keymap.dispatch("prompt.queue")
          },
        },
        {
          id: "queue_steer.edit_last",
          title: "Edit last queued prompt",
          group: "Prompt",
          bind: "up",
          run: () => {
            if (!shouldEditQueued(context)) return false
            context.keymap.dispatch("session.undo")
          },
        },
      ],
    }))

    context.ui.slot({
      append: "session.composer.top",
      render: (input) => <QueuedPrompts sessionID={input.sessionID} />,
    })
  },
})
