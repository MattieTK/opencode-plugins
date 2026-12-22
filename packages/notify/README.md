# opencode-notify

System popups with actionable buttons for Opencode. When Opencode needs permission or has a question, you'll receive a popup you can respond to directly – no need to switch back to the terminal.

## Features

- **Actionable buttons** – Accept, Always, Reject, or Dismiss permission requests directly from popups
- **Cross-platform** – Works on macOS (no dependencies), Linux, and Windows
- **Terminal focus detection** – Suppresses popups when your terminal is already focused
- **Quiet hours** – Optionally silence alerts during specified times
- **Child session control** – Choose whether to notify for subagent sessions
- **Auto-focus** – Optionally focus your terminal after responding to a popup
- **Timeouts** – Optionally close popups after a set time
- **History** – Optionally log every popup and how you answered it
- **Webhook** – Optionally send alerts to Slack, Discord or any URL
- **Idle alerts** – Optionally alert when the agent stops without requesting input

## Installation

Add the plugin to your Opencode configuration file (`~/.config/opencode/config.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-notify"]
}
```

On OpenCode V2 the key is `plugins`, in `~/.config/opencode/opencode.jsonc`:

```json
{
  "plugins": ["opencode-notify"]
}
```

The plugin is installed automatically at startup.

### Platform Dependencies

#### macOS

No additional dependencies. The plugin bundles a Swift app that displays notifications.

By default, the plugin uses native macOS Notification Centre banners. These appear in Notification Centre, respect Do Not Disturb, and show the app name as "OpenCode Request".

Optionally, set `nativeMacNotifications: false` to use modal alert dialogs instead. Modal dialogs support multiple action buttons (Accept/Reject/Dismiss) and bypass Do Not Disturb, but don't appear in Notification Centre.

#### Linux

Needs `notify-send`, which most desktops include (package `libnotify-bin` on Debian and Ubuntu, `libnotify` on Fedora and Arch). Action buttons need version 0.8 or later. With older versions the popup is shown without buttons.

#### Windows

Requires Windows 10 version 1709 or later. Button clicks need PowerShell 7.1 or later (`pwsh`). With Windows PowerShell the popup is shown but clicks are not reported. Some Windows setups do not report clicks even then ([#8](https://github.com/MattieTK/opencode-plugins/issues/8)).

## Configuration

Create `~/.config/opencode/opencode-notify.json`:

```json
{
  "sounds": {
    "permission": "Submarine",
    "error": "Basso"
  },
  "timeout": {
    "permission": 0,
    "question": 0,
    "error": 30,
    "idle": 60
  },
  "history": {
    "enabled": true,
    "path": null,
    "retentionDays": 30
  },
  "webhook": {
    "url": "https://hooks.slack.com/services/...",
    "events": ["permission", "question", "error", "idle"]
  },
  "quietHours": {
    "enabled": false,
    "start": "22:00",
    "end": "08:00"
  },
  "notifyChildSessions": false,
  "terminal": null,
  "focusAfterAction": true,
  "notifyOnIdle": false,
  "nativeMacNotifications": true
}
```

### Options

| Option                   | Type           | Default       | Description                                                                                      |
| ------------------------ | -------------- | ------------- | ------------------------------------------------------------------------------------------------ |
| `sounds.permission`      | string         | `"Submarine"` | Sound for permission requests and questions                                                      |
| `sounds.error`           | string         | `"Basso"`     | Sound for errors                                                                                 |
| `timeout.permission`     | number         | `0`           | Seconds before a permission popup closes by itself. `0` leaves it open                           |
| `timeout.question`       | number         | `0`           | The same, for questions                                                                          |
| `timeout.error`          | number         | `0`           | The same, for errors                                                                             |
| `timeout.idle`           | number         | `0`           | The same, for idle alerts                                                                        |
| `history.enabled`        | boolean        | `false`       | Log popups to a file                                                                             |
| `history.path`           | string \| null | `null`        | Log file. Defaults to `~/.config/opencode/opencode-notify.log`                                   |
| `history.retentionDays`  | number         | `30`          | Delete older entries at startup. `0` keeps everything                                            |
| `webhook.url`            | string \| null | `null`        | URL to send alerts to                                                                            |
| `webhook.events`         | array          | all four      | Any of `"permission"`, `"question"`, `"error"` and `"idle"`                                      |
| `quietHours.enabled`     | boolean        | `false`       | Enable quiet hours                                                                               |
| `quietHours.start`       | string         | `"22:00"`     | Quiet hours start (HH:MM)                                                                        |
| `quietHours.end`         | string         | `"08:00"`     | Quiet hours end (HH:MM)                                                                          |
| `notifyChildSessions`    | boolean        | `false`       | Notify for subagent sessions                                                                     |
| `terminal`               | string \| null | `null`        | Override terminal detection                                                                      |
| `focusAfterAction`       | boolean        | `true`        | Focus terminal after responding to a popup. When `false`, popups have a **Focus** button instead |
| `notifyOnIdle`           | boolean        | `false`       | Notify when the agent stops without requesting input                                             |
| `nativeMacNotifications` | boolean        | `true`        | Use macOS Notification Centre instead of modal dialogs (macOS only)                              |

### Timeouts

A popup that times out does nothing else: the request stays open in OpenCode, and your terminal is not brought to the front.

macOS banners and Linux popups with buttons close after 5 minutes even when the timeout is `0`. On Windows, the timeout also sets how long the plugin listens for a click, which is 6 seconds by default.

### History

With `history.enabled`, each popup adds one line of JSON to `~/.config/opencode/opencode-notify.log`, so you can see what happened while you were away:

```jsonl
{
  "timestamp": "2026-12-22T23:40:00.000Z",
  "event": "permission",
  "tool": "bash",
  "message": "npm test",
  "sessionID": "ses_123",
  "shown": true,
  "response": "accept"
}
```

- A line is written when its popup closes. `response` is how it ended: the button clicked, `view`, `dismissed` or `timeout`.
- `shown` is `false` for a request that arrived while another popup was open.
- Nothing is recorded during quiet hours or while your terminal is focused.
- Commands can contain secrets. The file can only be read by your user account.

### Webhook

Set `webhook.url` to also send alerts somewhere else, such as a Slack channel. Slack and Discord webhook URLs get a readable message. Any other URL gets this JSON in a POST request:

```json
{
  "timestamp": "2026-12-22T23:40:00.000Z",
  "event": "permission",
  "tool": "bash",
  "message": "npm test",
  "sessionID": "ses_123"
}
```

- Alerts are sent even when your terminal is focused or another popup is open, but not during quiet hours.
- Idle alerts are sent whether or not `notifyOnIdle` is on. Leave `"idle"` out of `webhook.events` to stop them.
- Messages contain the full command or question, so only use a URL you trust with them.
- You can't answer a request from Slack or Discord.

### Terminal Detection

The plugin auto-detects these terminals:

- Ghostty
- Kitty
- iTerm2
- WezTerm
- Apple Terminal
- Alacritty
- Hyper
- Windows Terminal

Set `terminal` in config to override if detection fails.

## How It Works

The plugin hooks into Opencode events:

1. **Permission requests** → Shows popup with Accept/Always/Reject/Dismiss buttons
2. **Questions** → Shows popup when Opencode asks a question with View/Dismiss buttons
3. **Session errors** → Shows error popup
4. **Session idle** → Optionally shows popup when the agent stops without requesting input (disabled by default, enable with `notifyOnIdle`). Only fires once per idle period – resets when the agent becomes active again.

When you click a button on a permission popup, the plugin:

1. Sends your response to Opencode via its API
2. Focuses your terminal window (if `focusAfterAction` is enabled)

## Comparison with Similar Plugins

| Feature                  | mohak34/opencode-notifier | This Plugin                               |
| ------------------------ | ------------------------- | ----------------------------------------- |
| Action buttons           | No                        | Yes                                       |
| macOS notifications      | osascript                 | CFUserNotification or Notification Centre |
| Linux notifications      | notify-send               | notify-send with action buttons           |
| Windows notifications    | node-notifier             | powertoast                                |
| Permission response      | Manual in terminal        | Click button                              |
| Terminal focus detection | No                        | Yes                                       |

## Development

```bash
# Install dependencies, from the repository root
pnpm install

# Run tests, including the built package against events recorded from OpenCode 1.x and 2.x
bun test

# Type check
pnpm run typecheck

# Build. The macOS popup app is only built on a Mac, with the Xcode Command Line Tools
pnpm run build
```

## Licence

MIT
