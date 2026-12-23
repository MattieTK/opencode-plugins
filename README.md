# opencode-plugins

A collection of plugins for [OpenCode](https://opencode.ai) V2, published under the `@mattietk` npm scope. `opencode-notify` keeps its original unscoped name and also works on V1.

## Packages

| Package                                                      | Type         | Description                                                                                                                                                     |
| ------------------------------------------------------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@mattietk/opencode-clef-guard`](./packages/clef-guard)     | Server + TUI | Uses Cloudflare's Clef decision model to score action risk, shows failing scores above prompts, and adds a sidebar ask-threshold meter with a 10-action average |
| [`opencode-notify`](./packages/notify)                       | Server       | Shows native popups with action buttons when OpenCode asks for permission, asks a question, or stops                                                            |
| [`@mattietk/opencode-queue-steer`](./packages/queue-steer)   | TUI          | Queues prompts submitted while the agent is running, lets `Up` edit the last queued prompt, and adds a `[steer]` button                                         |
| [`@mattietk/opencode-session-diff`](./packages/session-diff) | TUI          | Adds a **Changed files** sidebar section, file list panel, rename pairing, and full-file diff viewer with `j`/`k` change navigation                             |
| [`@mattietk/opencode-session-tree`](./packages/session-tree) | TUI          | Shows the session hierarchy (root and subagents) in the sidebar with live status, token counts, and costs                                                       |

## Installation

Server plugins go in `~/.config/opencode/opencode.jsonc` (or project `opencode.jsonc`), and TUI-only plugins go in `~/.config/opencode/cli.json`:

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "@mattietk/opencode-clef-guard",
      "options": {
        "askThreshold": 0.4,
      },
    },
  ],
}
```

```json
// ~/.config/opencode/cli.json
{
  "plugins": ["@mattietk/opencode-queue-steer", "@mattietk/opencode-session-diff", "@mattietk/opencode-session-tree"]
}
```

You can also install directly from GitHub before or instead of npm using OpenCode's subdirectory selector:

```sh
opencode plugin add 'github:MattieTK/opencode-plugins#main::path:packages/session-diff'
```

`opencode-notify` needs a build step, so install that one from npm.

See each package's README for full configuration, keybindings, and trade-offs.

## Development

```sh
pnpm install
pnpm run check   # type check, tests, and formatting across all packages
```

The `opencode-notify` tests and build also need [Bun](https://bun.sh).

## Publishing

Each package is configured with `"publishConfig": { "access": "public" }`. From the repository root:

```sh
# Publish a single package
pnpm --filter @mattietk/opencode-clef-guard publish

# Or publish all packages that have an unpublished version
pnpm -r publish
```

Publish `opencode-notify` from a Mac. Its `prepack` script builds the package, including the macOS popup app, and stops the publish if that app is missing.

## Licence

MIT
