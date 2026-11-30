# @mattietk/opencode-session-tree

An [OpenCode](https://opencode.ai) V2 TUI plugin that adds a **Sessions** tree to the top of the session sidebar, showing the root session and all descendant subagent sessions with live execution status, token counts, and costs.

## Features

- **Full session hierarchy (`sidebar.content`)** – Walks ancestors to find the root session and lists all non-archived descendants in chronological order with box-drawing prefixes.
- **Live status indicators** – Updates automatically from server session events (`●` running, `✓` succeeded, `✕` failed, `■` interrupted, `○` idle).
- **Per-session and total usage** – Displays input + output token counts and USD cost for each session row and the combined total for the tree in the header.
- **Click to switch** – Clicking any row in the tree navigates directly to that session.

## Installation

Add the plugin to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["@mattietk/opencode-session-tree"]
}
```

Or install directly from GitHub:

```sh
opencode plugin add 'github:MattieTK/opencode-plugins#main::path:packages/session-tree'
```

## Development

```sh
pnpm run typecheck
```

## Licence

MIT
