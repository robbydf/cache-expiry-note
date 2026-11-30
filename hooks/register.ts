import type { EngineInterface, Register, Timer, TurnUsage } from 'claude-code'

const MINUTE = 60 * 1000
// The two prompt cache lifetimes, and how long before the end to warn.
const ONE_HOUR = { ttlMs: 60 * MINUTE, warnMs: 10 * MINUTE }
const FIVE_MINUTES = { ttlMs: 5 * MINUTE, warnMs: MINUTE }
// Short polls rather than one long wait, which can run late after the computer sleeps.
// A short warning is checked more often: at least four times within it.
const POLL_MS = 30 * 1000
const TITLE = 'Claude Code cache expiring'

// Text arrives in environment variables, so nothing needs quoting inside the script.
const WINDOWS_TOAST = [
  // Without this a failed line still lets the script exit 0.
  "$ErrorActionPreference = 'Stop'",
  "$m = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]",
  "$x = $m::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$t = $x.GetElementsByTagName('text')",
  "$null = $t.Item(0).AppendChild($x.CreateTextNode($env:CACHE_NOTE_TITLE))",
  "$null = $t.Item(1).AppendChild($x.CreateTextNode($env:CACHE_NOTE_BODY))",
  "$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
  "$m::CreateToastNotifier($id).Show((New-Object Windows.UI.Notifications.ToastNotification $x))",
].join('; ')

const twoDigits = (n: number) => String(n).padStart(2, '0')

// The time on the computer Claude Code runs on, with its offset for a reader elsewhere.
function localTime(ms: number): string {
  const date = new Date(ms)
  const offset = -date.getTimezoneOffset()
  const size = Math.abs(offset)
  const zone = `UTC${offset < 0 ? '-' : '+'}${twoDigits(Math.floor(size / 60))}:${twoDigits(size % 60)}`

  return `${date.toTimeString().slice(0, 8)} (${zone})`
}

// Where the notification went, or why none was sent.
type Sent = { via: string } | { reason: string }

const TOOL_FAILED: Sent = { reason: 'the system tool failed' }

// Many Linux notification daemons read the body as markup.
const escapeMarkup = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// The system's own notification tool.
async function systemNotify($: EngineInterface, body: string): Promise<Sent> {
  try {
    if ((await $.env.get('OS')) === 'Windows_NT') {
      const run = await $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_TOAST], {
        env: { CACHE_NOTE_TITLE: TITLE, CACHE_NOTE_BODY: body },
      })

      return run.exitCode === 0 ? { via: 'PowerShell' } : TOOL_FAILED
    }

    const system = (await $.process.run(['uname', '-s'])).stdout.trim()
    const argv =
      system === 'Darwin'
        ? ['osascript', '-e', 'on run a', '-e', 'display notification (item 2 of a) with title (item 1 of a)', '-e', 'end run', TITLE, body]
        : ['notify-send', '--', TITLE, escapeMarkup(body)]

    return (await $.process.run(argv)).exitCode === 0 ? { via: argv[0] ?? '' } : TOOL_FAILED
  } catch {
    // The tool is missing (for example no notify-send): the in-session note still shows.
    return TOOL_FAILED
  }
}

// Claude Code's own notification first; the system tool when that has no way to show the text.
async function notify($: EngineInterface, body: string): Promise<Sent> {
  try {
    const result = await $.ui.notify(body, { title: TITLE })
    // A terminal bell rings without showing the text.
    if (result.isSent && result.channel !== 'terminal_bell') return { via: `Claude Code (${result.channel})` }
    // The person's own choice, or another mod's: the system tool would override it.
    if (!result.isSent && result.reason === 'disabled') return { reason: 'notifications are disabled' }
    if (!result.isSent && result.reason === 'refused') return { reason: 'it was refused' }
  } catch {
    // The call failed: try the system tool.
  }

  return systemNotify($, body)
}

// A "system" row is a notice: shown in the session, never sent to the model.
async function post($: EngineInterface, expiresAt: number, folder: string, isNoted = true): Promise<Sent> {
  // The instruction comes first: a pop-up may show only the start of the text.
  const text = `Run /compact focus on [what to keep] before ${localTime(expiresAt)}, when the prompt cache expires. Continuing after that re-caches the whole context at the higher cache-write price, so compact first to make it smaller.`
  $.ui.toast(text, { timeoutMs: 30000 })
  // Started first and awaited last: neither the notification nor the note waits for the other.
  const sending = notify($, folder ? `${folder}: ${text}` : text)
  if (isNoted) {
    try {
      await $.session.append({ message: { type: 'system', content: [{ type: 'text', text }] } })
    } catch {
      // The session refused the note; the notification is already on its way.
    }
  }

  return sending
}

// Which lifetime a request wrote, the shorter when it wrote both; undefined when it does not say.
function lifetimeOf(usage: TurnUsage) {
  if (usage.ephemeral_5m_input_tokens) return FIVE_MINUTES
  if (usage.ephemeral_1h_input_tokens) return ONE_HOUR

  return undefined
}

export const register: Register = on => {
  let timer: Timer | undefined
  let folder = ''
  // The main conversation's cache: its lifetime, and when a request last used it.
  let lifetime = ONE_HOUR
  let usedAt: number | undefined
  // Whether this conversation already has a note about a five-minute cache.
  let hasShortNote = false

  const cancel = () => {
    timer?.cancel()
    timer = undefined
  }

  // The conversation the cache held is gone.
  const forget = () => {
    cancel()
    usedAt = undefined
    hasShortNote = false
  }

  on('session.start', async ($, e, next) => {
    folder = e.cwd.split(/[\\/]/).filter(Boolean).pop() ?? ''
    await $.command.register({ name: 'cache-note-test', description: 'Show the cache expiry warning now' })

    return next(e)
  })

  on('command.run', { command: 'cache-note-test' }, async $ => {
    const sent = await post($, (await $.clock.now()) + lifetime.warnMs, folder)
    const outcome = 'via' in sent ? `Sent the notification through ${sent.via}.` : `No desktop notification: ${sent.reason}.`

    return { text: `Posted a test cache note. ${outcome}` }
  })

  on('turn.start', ($, e, next) => {
    if (!e.agentId) cancel()

    return next(e)
  })

  // A cache lifetime counts from when the request that used it was sent.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e)

    const sentAt = await $.clock.now()
    const result = yield* next(e)
    const usage = result.usage
    // A failed request, or one that neither read nor wrote, left the cache as it was.
    if (usage && usage.cache_read_input_tokens + usage.cache_creation_input_tokens > 0) {
      usedAt = sentAt
      lifetime = lifetimeOf(usage) ?? lifetime
    }

    return result
  })

  // /clear and /resume end this conversation while the mod keeps running.
  on('session.end', ($, e, next) => {
    forget()
    lifetime = ONE_HOUR

    return next(e)
  })

  // A compaction replaces the cached conversation; the next reply starts a new countdown.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (!e.agentId && e.trigger !== 'precompute' && result.skip === undefined) forget()

    return result
  })

  on('turn.complete', ($, e, next) => {
    // Subagent turns do not use the main conversation's cache.
    if (!e.agentId && usedAt !== undefined) {
      // Nothing is awaited here, so a turn starting meanwhile cannot slip in between.
      cancel()
      const armed = lifetime
      const expiresAt = usedAt + armed.ttlMs
      const warnAt = expiresAt - armed.warnMs
      const check = async () => {
        const now = await $.clock.now()
        // Cancelled or replaced while the time was being read.
        if (timer !== poll || now < warnAt) return
        cancel()
        // Past the expiry, after the computer slept: the cache is already gone.
        if (now >= expiresAt) return
        // Five-minute warnings come with every short pause, so only the first stays in the session.
        const isShort = armed === FIVE_MINUTES
        const isNoted = !isShort || !hasShortNote
        if (isShort) hasShortNote = true
        await post($, expiresAt, folder, isNoted)
      }
      const poll = $.clock.every(Math.min(POLL_MS, armed.warnMs / 4), check)
      timer = poll
      // The warning time may already have passed, after a long reply.
      check().catch(() => {})
    }

    return next(e)
  })
}
