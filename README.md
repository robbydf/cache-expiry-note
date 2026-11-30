# cache-expiry-note

Warns you before the Claude Code prompt cache expires. You get a desktop notification and a note inside the session, both telling you to run `/compact focus on [what to keep]` while the cache is still warm. The model never reads the note. Starting another turn, `/clear`, `/resume` or a compaction cancels the countdown.

The mod reads which cache lifetime each request of the main conversation wrote, and counts from when that request was sent:

| Cache lifetime | Warning |
| --- | --- |
| 1 hour | 10 minutes before the end, so after about 50 idle minutes |
| 5 minutes | 1 minute before the end, so after about 4 idle minutes |

The warning states when the cache expires, to the second, on the clock of the computer Claude Code runs on, with its UTC offset. The time is counted from when the request was sent, so it can be a few seconds early:

```
Run /compact focus on [what to keep] before 14:35:20 (UTC+08:00), when the prompt cache expires. After that, the next turn re-caches the whole context at a higher price.
```

A 5-minute cache cannot be warned about 10 minutes ahead. With one, every pause of about 4 minutes brings a toast and a notification, but only the first leaves a note in the session until `/clear`, `/resume` or a compaction.

## Install

```
claude plugin marketplace add robbydf/claude-plugins
claude plugin install cache-expiry-note@robbydf-plugins
```

Start a new session, then run `/cache-note-test` to try it.

## Notifications

The mod first asks Claude Code to notify you through your `preferredNotifChannel`. If Claude Code has no way to send it, or the channel is only a terminal bell, it uses the system's own tool. If you disabled notifications, or another mod refused this one, no desktop notification is sent. The tool for each system:

| System | Fallback tool | Status |
| --- | --- | --- |
| Windows | PowerShell toast | Command tested; pop-up from inside the mod not yet confirmed |
| macOS | `osascript` | Best effort, not run on a real Mac |
| Linux | `notify-send` (libnotify) | Best effort, not run on a real Linux desktop |

Claude Code's own notification has not been seen working from this mod yet. When Claude Code reports it as sent, the mod cannot tell whether your terminal or system showed it, and does not use the fallback. The in-session note does not depend on either. The fallback runs on the machine Claude Code runs on, so in WSL or a remote session it usually does not appear.

## Limits

- Needs a Claude Code version that supports hook modules.
- If a request does not report which lifetime it wrote, the last one seen is kept, starting from 1 hour.
- The timer lives in the session: if Claude Code closes the session, no warning is sent.
- Some background requests (for example a forked subagent) can refresh the cache, so the real expiry can be later than the stated one.
- Reloading mods (`/reload-plugins`, an update) drops a pending countdown until the next reply.
- To change the timing, edit `ONE_HOUR` and `FIVE_MINUTES` in `hooks/register.ts`.

## Development

```
claude plugin validate .
claude plugin test .
```

CI runs both on every pull request, see `.github/workflows/ci.yml`.

## License

MIT, see [LICENSE](LICENSE).
