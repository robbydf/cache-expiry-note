# cache-expiry-note

Warns you 55 minutes after Claude Code finishes a reply, five minutes before the 1-hour prompt cache expires. You get a desktop notification and a note inside the session. The model never reads the note. Starting another turn cancels the countdown.

## Install

```
claude plugin marketplace add robbydf/claude-plugins
claude plugin install cache-expiry-note@robbydf-plugins
```

Start a new session, then run `/cache-note-test` to try it.

## Platforms

| System | Notification tool | Status |
| --- | --- | --- |
| Windows | PowerShell toast | Command tested; pop-up from inside the mod not yet confirmed |
| macOS | `osascript` | Best effort, not run on a real Mac |
| Linux | `notify-send` (libnotify) | Best effort, not run on a real Linux desktop |

The in-session note does not depend on the notification tool.

## Limits

- Needs a Claude Code version that supports hook modules.
- Assumes the 1-hour cache of a Claude subscription within its usage limits. With a 5-minute cache the warning comes too late.
- The timer lives in the session: if Claude Code closes the session, no warning is sent.
- To change the timing, edit `TTL_MS` and `WARN_MS` in `hooks/register.ts`.

## Development

```
claude plugin test .
```
