import type { EngineInterface, Register, Timer } from 'claude-code'

// Matches the Windows notification hook: 1-hour cache, warn 5 minutes before.
const TTL_MS = 60 * 60 * 1000
const WARN_MS = 5 * 60 * 1000

const clockTime = (ms: number) => new Date(ms).toTimeString().slice(0, 5)

// A "system" row is a notice: shown in the session, never sent to the model.
async function post($: EngineInterface, expiresAt: number) {
  const text = `Prompt cache expires at ${clockTime(expiresAt)}. Send a message before then to keep it warm.`
  $.ui.toast(text, { timeoutMs: 30000 })
  await $.session.append({ message: { type: 'system', content: [{ type: 'text', text }] } })
}

export const register: Register = on => {
  let timer: Timer | undefined

  const cancel = () => {
    timer?.cancel()
    timer = undefined
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'cache-note-test', description: 'Show the cache expiry note now' })

    return next(e)
  })

  on('command.run', { command: 'cache-note-test' }, async $ => {
    await post($, (await $.clock.now()) + WARN_MS)

    return { text: 'Posted a test cache note.' }
  })

  on('turn.start', ($, e, next) => {
    cancel()

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    // Subagent turns do not use the main conversation's cache.
    if (!e.agentId) {
      cancel()
      const expiresAt = (await $.clock.now()) + TTL_MS
      timer = $.clock.after(TTL_MS - WARN_MS, async () => {
        // Late after the computer slept: the cache is already gone.
        if ((await $.clock.now()) < expiresAt) await post($, expiresAt)
      })
    }

    return next(e)
  })
}
