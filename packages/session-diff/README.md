# @mattietk/opencode-session-diff

An [OpenCode](https://opencode.ai) V2 TUI plugin that adds a **Changed files** section to the session sidebar, opening a second sidebar panel listing every file changed in the session and a full-file diff viewer with `j`/`k` navigation between diffed parts.

## Features

- **Main sidebar summary (`sidebar.content`)** – Displays the number of changed files and total `+additions -deletions` across the session, with an `[open]` / `[close]` toggle.
- **Changed files panel (`session.panel`)** – Lists all files changed across the session (with automatic `vcs.diff` branch fallback when a turn spans a worktree/location switch, plus a manual source toggle).
- **Full-file diff view** – Syntax-highlighted unified or split diff (`<diff>`) with line numbers and `j`/`k` jumping directly between diffed change blocks.
- **Rename detection & manual pairing** – Automatically pairs deleted and added files that represent renames (including renames with substantial edits) into a single `R` diff (`old → new`). Also supports manual pairing (`x`) and unpairing (`u`).

## Installation

Add the plugin to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["@mattietk/opencode-session-diff"]
}
```

Or install directly from GitHub:

```sh
opencode plugin add 'github:MattieTK/opencode-plugins#main::path:packages/session-diff'
```

## Keybindings

### Opening the panel

- Click **Changed files** / `[open]` in the session sidebar
- Run `/changes` (or `/session-diff`)
- Command palette: **Toggle changed files panel** (`session_diff.toggle`)

### Changed files list

| Key                      | Action                                                      |
| ------------------------ | ----------------------------------------------------------- |
| `j` / `k`, `↑` / `↓`     | Select next / previous file (`g` / `G` for first / last)    |
| `Enter`, `l`, `→`, click | Open file in full diff view                                 |
| `x`                      | Pair selected `A` / `D` file with a counterpart as a rename |
| `u`                      | Split selected `R` rename back into `D` and `A`             |
| `s`                      | Cycle diff source (`auto` / `branch` / `working`)           |
| `f`                      | Toggle fullscreen / side panel                              |
| `r`                      | Refresh                                                     |
| `Esc`, `q`               | Close panel                                                 |

### Full diff view

| Key                                             | Action                                             |
| ----------------------------------------------- | -------------------------------------------------- |
| `j` / `k`                                       | Jump to next / previous diffed part                |
| `↑` / `↓`, `Ctrl+d` / `Ctrl+u`, `PgUp` / `PgDn` | Scroll within the file                             |
| `g` / `G`, `Home`                               | First / last diffed part, or top of file           |
| `[` / `]`, `p` / `n`                            | Previous / next changed file                       |
| `v`                                             | Toggle unified / split view                        |
| `c`                                             | Toggle full-file diff / 3-line context hunks       |
| `x` / `u`                                       | Compare `A`/`D` file as rename / unpair `R` rename |
| `f`                                             | Toggle fullscreen / side panel                     |
| `r`                                             | Refresh                                            |
| `Esc`, `b`, `Backspace`                         | Return to changed files list                       |
| `q`                                             | Close panel                                        |

## Development

```sh
pnpm run typecheck
pnpm test
```

## Licence

MIT
