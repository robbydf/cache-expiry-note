import type { EngineInterface, Register, Timer } from 'claude-code'

// The 1-hour cache of a Claude subscription; warn 5 minutes before it ends.
const TTL_MS = 60 * 60 * 1000
const WARN_MS = 5 * 60 * 1000
const TITLE = 'Claude Code cache expiring'

// Text arrives in environment variables, so nothing needs quoting inside the script.
const WINDOWS_TOAST = [
  "$m = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]",
  "$x = $m::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$t = $x.GetElementsByTagName('text')",
  "$null = $t.Item(0).AppendChild($x.CreateTextNode($env:CACHE_NOTE_TITLE))",
  "$null = $t.Item(1).AppendChild($x.CreateTextNode($env:CACHE_NOTE_BODY))",
  "$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'",
  "$m::CreateToastNotifier($id).Show((New-Object Windows.UI.Notifications.ToastNotification $x))",
].join('; ')

const clockTime = (ms: number) => new Date(ms).toTimeString().slice(0, 5)

// A desktop notification through the system's own tool. False when it could not be sent.
async function notify($: EngineInterface, body: string): Promise<boolean> {
  try {
    if ((await $.env.get('OS')) === 'Windows_NT') {
      const run = await $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_TOAST], {
        env: { CACHE_NOTE_TITLE: TITLE, CACHE_NOTE_BODY: body },
      })

      return run.exitCode === 0
    }

    const system = (await $.process.run(['uname', '-s'])).stdout.trim()
    const argv =
      system === 'Darwin'
        ? ['osascript', '-e', 'on run a', '-e', 'display notification (item 2 of a) with title (item 1 of a)', '-e', 'end run', TITLE, body]
        : ['notify-send', TITLE, body]

    return (await $.process.run(argv)).exitCode === 0
  } catch {
    // The tool is missing (for example no notify-send): the in-session note still shows.
    return false
  }
}

// A "system" row is a notice: shown in the session, never sent to the model.
async function post($: EngineInterface, expiresAt: number, folder: string): Promise<boolean> {
  const text = `Prompt cache expires at ${clockTime(expiresAt)}. Send a message before then to keep it warm.`
  $.ui.toast(text, { timeoutMs: 30000 })
  await $.session.append({ message: { type: 'system', content: [{ type: 'text', text }] } })

  return notify($, folder ? `${folder}: ${text}` : text)
}

export const register: Register = on => {
  let timer: Timer | undefined
  let folder = ''

  const cancel = () => {
    timer?.cancel()
    timer = undefined
  }

  on('session.start', async ($, e, next) => {
    folder = e.cwd.split(/[\/]/).filter(Boolean).pop() ?? ''
    await $.command.register({ name: 'cache-note-test', description: 'Show the cache expiry warning now' })

    return next(e)
  })

  on('command.run', { command: 'cache-note-test' }, async $ => {
    const isSent = await post($, (await $.clock.now()) + WARN_MS, folder)

    return {
      text: isSent
        ? 'Posted a test cache note and sent a desktop notification.'
        : 'Posted a test cache note. The desktop notification could not be sent.',
    }
  })

  on('turn.start', ($, e, next) => {
    if (!e.agentId) cancel()

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    // Subagent turns do not use the main conversation's cache.
    if (!e.agentId) {
      cancel()
      const expiresAt = (await $.clock.now()) + TTL_MS
      timer = $.clock.after(TTL_MS - WARN_MS, async () => {
        // Late after the computer slept: the cache is already gone.
        if ((await $.clock.now()) < expiresAt) await post($, expiresAt, folder)
      })
    }

    return next(e)
  })
}
