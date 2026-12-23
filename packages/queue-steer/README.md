# @mattietk/opencode-queue-steer

An [OpenCode](https://opencode.ai) V2 TUI plugin that changes how follow-up prompts work while an agent is running: pressing `Return` queues the prompt instead of interrupting immediately, pressing `Up` in an empty prompt pulls the last queued message back into the composer for editing, and a bar above the composer lists queued prompts with a clickable `[steer]` action.

## Features

- **Queue on `Return` while running** – When the current session is running and the main prompt is focused (not shell mode or secondary inputs like permission rejections), pressing `Return` dispatches `prompt.queue`. Commands that take arguments, such as `/btw`, cannot be queued, so they run straight away.
- **Edit last queued prompt with `Up`** – When the prompt is empty and the last user message is still pending in the queue, pressing `Up` restores it into the composer without interrupting the agent or reverting completed turns.
- **Queued prompt list (`session.composer.top`)** – Renders each queued prompt above the composer with a `[steer]` button that promotes that inbox item to `"steer"` delivery.

## Installation

Add the plugin to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["@mattietk/opencode-queue-steer"]
}
```

Or install directly from GitHub:

```sh
opencode plugin add 'github:MattieTK/opencode-plugins#main::path:packages/queue-steer'
```

## Notes

To avoid overriding `Return` or `Up` in permission prompts, form inputs, or shell mode, the plugin checks OpenCode's internal prompt renderable traits. If those host internals change in a future OpenCode release, the check fails closed and the keys fall back to OpenCode's built-in behaviour.

## Development

```sh
pnpm run typecheck
pnpm run test
```

## Licence

MIT
