# cache-expiry-note

Warns you 55 minutes after Claude Code finishes a reply, five minutes before the 1-hour prompt cache expires. You get a Windows notification and a note inside the session. The model never reads the note. Sending another message cancels the countdown.

## Install

```powershell
claude plugin marketplace add robbydf/cache-expiry-note
```

```powershell
claude plugin install cache-expiry-note@cache-expiry-note
```

Start a new session, then run `/cache-note-test` to check the in-session note.

## Limits

- Windows notifications need Windows. The in-session note needs a Claude Code version that supports hook modules.
- Assumes the 1-hour cache of a Claude subscription within its usage limits. With a 5-minute cache the warning comes too late.
- To change the timing, edit `$WarnSeconds` in `scripts/cache-expiry-reminder.ps1` and `WARN_MS` in `hooks/register.ts`.
- Do not also keep a hand-installed copy (hooks in `settings.json`, or `~/.claude/skills/cache-expiry-note`), or you get every warning twice.
