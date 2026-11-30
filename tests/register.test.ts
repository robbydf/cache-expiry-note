import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, UiNotifyResult } from 'claude-code'

const RAN = { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
const DONE = { turnId: 't1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as const
const WINDOWS: Record<string, string> = { OS: 'Windows_NT' }
const APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
const MINUTE = 60 * 1000
const NOT_SENT: UiNotifyResult = { isSent: false, reason: 'no-channel' }
const HISTORY = [{ role: 'user' as const, text: 'hi', toolUses: [] }]
const BODY = /^Run \/compact focus on \[what to keep\] before \d\d:\d\d:\d\d \(UTC[+-]\d\d:\d\d\), when the prompt cache expires\. Continuing after that re-caches the whole context at the higher cache-write price, so compact first to make it smaller\.$/
const TYPED = { command: 'cache-note-test', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

// What a request reports, picked by the model name the test sends.
const tokens = (read: number, fiveMinute: number, oneHour: number) => ({
  input_tokens: 1,
  output_tokens: 1,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: fiveMinute + oneHour,
  ...(fiveMinute + oneHour > 0 && { ephemeral_5m_input_tokens: fiveMinute, ephemeral_1h_input_tokens: oneHour }),
  model: 'm',
})
const USAGE = {
  'one-hour': tokens(0, 0, 100),
  'five-minute': tokens(0, 100, 0),
  both: tokens(0, 50, 50),
  'read-only': tokens(100, 0, 0),
  uncached: tokens(0, 0, 0),
  failed: null,
}
type Kind = keyof typeof USAGE

type Run = { argv: readonly string[]; env: Record<string, string | undefined> }
type Options = { env?: Record<string, string>; uname?: string; exitCode?: number; native?: () => UiNotifyResult | Promise<UiNotifyResult>; during?: () => Promise<void> }

// Stand-ins for everything the mod reaches, except the clock and the session.
function stubs(on: On, { env = WINDOWS, uname = '', exitCode = 0, native = () => NOT_SENT, during }: Options = {}) {
  mock.env(on, env)
  const runs: Run[] = []
  const toasts: string[] = []
  const notices: { text: string; title?: string }[] = []
  on('process.run', (_, e) => {
    runs.push({ argv: e.argv, env: { ...e.init?.env } })

    return { value: e.argv[0] === 'uname' ? { ...RAN, stdout: uname } : { ...RAN, exitCode } }
  })
  on('ui.notify', async (_, e) => {
    notices.push({ text: e.text, title: e.title })

    return { value: await native() }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('turn.step', async function* (_, e) {
    await during?.()
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: USAGE[e.model as Kind] }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.compact', (_, e) => (e.instructions === 'veto' ? { skip: 'no' } : { messages: e.messages }))
  on('command.register', () => ({ value: { command: 'cache-note-test' } }))
  const sent = () => runs.filter(r => r.argv[0] !== 'uname')

  return { runs, toasts, notices, sent }
}

function setup(on: On, options?: Options) {
  const clock = mock.clock(on)
  const session = mock.session(on)

  return { clock, session, ...stubs(on, options) }
}

async function request($: Engine, kind: Kind, agentId?: string) {
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: kind, messageCount: 1, agentId })) {
    // The stand-in yields nothing.
  }
}

// One turn of the main conversation: a request, then the turn's end.
async function reply($: Engine, kind: Kind = 'one-hour') {
  await $.turn.start({ turnId: 't1', text: 'hi' })
  await request($, kind)
  await $.turn.complete(DONE)
}

test('warns once, ten minutes before a one-hour cache expires, on Windows, with the registered app id', async ($, on) => {
  const { clock, session, toasts, sent } = setup(on)

  await reply($)
  await clock.advance(49 * MINUTE)
  expect(sent()).toEqual([])
  await clock.advance(2 * MINUTE)

  expect(sent().length).toBe(1)
  const [run] = sent()
  expect(run?.argv.slice(0, 4)).toEqual(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command'])
  expect(run?.argv[4]).toContain(`$id = '${APP_ID}'`)
  expect(run?.argv[4]?.startsWith("$ErrorActionPreference = 'Stop'")).toBe(true)
  expect(run?.env.CACHE_NOTE_TITLE).toBe('Claude Code cache expiring')
  expect(run?.env.CACHE_NOTE_BODY).toMatch(BODY)
  expect(toasts.length).toBe(1)
  expect(session.appended().map(r => r.message.type)).toEqual(['system'])
})

test('warns through osascript on macOS', async ($, on) => {
  const { clock, sent } = setup(on, { env: {}, uname: 'Darwin\n' })

  await reply($)
  await clock.advance(56 * MINUTE)

  expect(sent().length).toBe(1)
  const argv = sent()[0]?.argv ?? []
  expect(argv[0]).toBe('osascript')
  expect(argv[argv.length - 2]).toBe('Claude Code cache expiring')
  expect(argv[argv.length - 1]).toMatch(BODY)
})

test('warns through notify-send on Linux, with the folder name escaped', async ($, on) => {
  const { clock, notices, sent } = setup(on, { env: {}, uname: 'Linux\n' })

  await $.session.start({ cwd: '/home/me/a<b>&c', surface: 'terminal', isInteractive: true })
  await reply($)
  await clock.advance(56 * MINUTE)

  expect(sent().length).toBe(1)
  const argv = sent()[0]?.argv ?? []
  expect(argv.slice(0, 3)).toEqual(['notify-send', '--', 'Claude Code cache expiring'])
  expect(argv[3]).toMatch(/^a&lt;b&gt;&amp;c: Run \/compact/)
  expect(notices[0]?.text).toMatch(/^a<b>&c: Run \/compact/)
})

for (const cwd of ['C:\\Users\\me\\proj', '/home/me/proj', '/home/me/proj/']) {
  test(`starts the notification with the folder name of ${cwd}`, async ($, on) => {
    const { clock, sent } = setup(on)

    await $.session.start({ cwd, surface: 'desktop', isInteractive: true })
    await reply($)
    await clock.advance(56 * MINUTE)

    expect(sent()[0]?.env.CACHE_NOTE_BODY).toMatch(/^proj: Run \/compact/)
  })
}

for (const channel of ['client', 'kitty'] as const) {
  test(`uses only Claude Code's notification when the ${channel} channel sends it`, async ($, on) => {
    const { clock, notices, runs } = setup(on, { native: () => ({ isSent: true, channel }) })

    await reply($)
    await clock.advance(56 * MINUTE)

    expect(notices.length).toBe(1)
    expect(notices[0]?.title).toBe('Claude Code cache expiring')
    expect(notices[0]?.text).toMatch(BODY)
    expect(runs).toEqual([])
  })
}

// A bell rings without showing any text.
test('adds the system pop-up when the only channel is a terminal bell', async ($, on) => {
  const { clock, sent } = setup(on, { native: () => ({ isSent: true, channel: 'terminal_bell' }) })

  await reply($)
  await clock.advance(56 * MINUTE)

  expect(sent().length).toBe(1)
})

for (const kind of ['five-minute', 'both'] as const) {
  test(`warns after 4 minutes when the request wrote a ${kind} cache`, async ($, on) => {
    const { clock, sent } = setup(on)

    await reply($, kind)
    await clock.advance(3 * MINUTE)
    expect(sent()).toEqual([])
    await clock.advance(1.5 * MINUTE)

    expect(sent().length).toBe(1)
  })
}

test('a request that only read the cache keeps the lifetime last seen', async ($, on) => {
  const { clock, sent } = setup(on)

  await reply($, 'five-minute')
  await reply($, 'read-only')
  await clock.advance(4.5 * MINUTE)

  expect(sent().length).toBe(1)
})

test('a later one-hour write returns to the one-hour timing', async ($, on) => {
  const { clock, sent } = setup(on)

  await reply($, 'five-minute')
  await reply($, 'one-hour')
  await clock.advance(49 * MINUTE)
  expect(sent()).toEqual([])
  await clock.advance(2 * MINUTE)

  expect(sent().length).toBe(1)
})

test('counts from when the request was sent, not from the end of the reply', async ($, on) => {
  // The response takes ten minutes to arrive.
  let arrives = () => Promise.resolve()
  const { clock, sent } = setup(on, { during: () => arrives() })
  arrives = () => clock.sleep(10 * MINUTE)

  const pending = request($, 'one-hour')
  await clock.advance(10 * MINUTE)
  await pending
  await $.turn.complete(DONE)
  await clock.advance(39 * MINUTE)
  expect(sent()).toEqual([])
  await clock.advance(2 * MINUTE)

  expect(sent().length).toBe(1)
})

for (const kind of ['failed', 'uncached'] as const) {
  test(`a turn whose request ${kind === 'failed' ? 'failed' : 'cached nothing'} keeps the earlier expiry`, async ($, on) => {
    const { clock, sent } = setup(on)

    await reply($)
    await clock.advance(30 * MINUTE)
    await reply($, kind)
    await clock.advance(26 * MINUTE)

    expect(sent().length).toBe(1)
  })

  test(`no warning when the only request ${kind === 'failed' ? 'failed' : 'cached nothing'}`, async ($, on) => {
    const { clock, sent } = setup(on)

    await reply($, kind)
    await clock.advance(70 * MINUTE)

    expect(sent()).toEqual([])
  })
}

test('a new turn cancels the warning', async ($, on) => {
  const { clock, sent } = setup(on)

  await reply($)
  await $.turn.start({ turnId: 't2', text: 'hi' })
  await clock.advance(70 * MINUTE)

  expect(sent()).toEqual([])
})

test('a second reply restarts the countdown', async ($, on) => {
  const { clock, sent } = setup(on)

  await reply($)
  await clock.advance(30 * MINUTE)
  await reply($)
  await clock.advance(30 * MINUTE)
  expect(sent()).toEqual([])
  await clock.advance(26 * MINUTE)

  expect(sent().length).toBe(1)
})

test('subagent turns and requests change nothing', async ($, on) => {
  const { clock, sent } = setup(on)

  await request($, 'one-hour', 'a1')
  await $.turn.complete({ ...DONE, agentId: 'a1' })
  await clock.advance(60 * MINUTE)
  expect(sent()).toEqual([])

  await reply($)
  await clock.advance(30 * MINUTE)
  await $.turn.start({ turnId: 't2', text: 'go', agentId: 'a1' })
  await request($, 'five-minute', 'a1')
  await $.turn.complete({ ...DONE, agentId: 'a1' })
  await clock.advance(19 * MINUTE)
  expect(sent()).toEqual([])
  await clock.advance(2 * MINUTE)

  expect(sent().length).toBe(1)
})

for (const reason of ['clear', 'resume'] as const) {
  test(`ending the conversation (${reason}) forgets the countdown`, async ($, on) => {
    const { clock, session, sent } = setup(on)

    await reply($)
    await $.session.end({ reason, sessionId: 's1', resume: { id: 's1' } })
    // A turn with no request of its own must not bring the old one back.
    await $.turn.complete(DONE)
    await clock.advance(70 * MINUTE)

    expect(sent()).toEqual([])
    expect(session.appended()).toEqual([])
  })
}

test('compacting the conversation forgets the countdown', async ($, on) => {
  const { clock, sent } = setup(on)

  await reply($)
  await $.session.compact({ trigger: 'manual', messages: [...HISTORY] })
  await $.turn.complete(DONE)
  await clock.advance(70 * MINUTE)

  expect(sent()).toEqual([])
})

test('a precompute or a subagent compaction leaves the warning pending', async ($, on) => {
  const { clock, sent } = setup(on)

  await reply($)
  await $.session.compact({ trigger: 'precompute', messages: [...HISTORY] })
  await $.session.compact({ trigger: 'auto', messages: [...HISTORY], agentId: 'a1' })
  await clock.advance(56 * MINUTE)

  expect(sent().length).toBe(1)
})

test('a vetoed compaction leaves the warning pending', async ($, on) => {
  const { clock, sent } = setup(on)

  await reply($)
  await $.session.compact({ trigger: 'manual', instructions: 'veto', messages: [...HISTORY] })
  await clock.advance(56 * MINUTE)

  expect(sent().length).toBe(1)
})

// Runs queued work until the condition holds, without counting on how many steps it takes.
async function until(condition: () => boolean) {
  for (let i = 0; i < 100000 && !condition(); i++) await Promise.resolve()
  expect(condition()).toBe(true)
}

// A hand-driven clock stands for a computer that slept: one poll, much later.
for (const [name, wokeAt, expected] of [
  ['with time still left', 58, 1],
  ['after the expiry', 61, 0],
] as const) {
  test(`waking ${name} sends ${expected} warnings`, async ($, on) => {
    const { toasts, sent } = stubs(on)
    mock.session(on)
    let now = 0
    let reads = 0
    let wake: (() => void) | undefined
    on('clock.now', () => {
      reads += 1

      return { value: now }
    })
    on('clock.every', () => new Promise<{ value: undefined }>(r => (wake = () => r({ value: undefined }))))

    await reply($)
    // The second read is the check made as the countdown starts.
    await until(() => wake !== undefined && reads >= 2)
    now = wokeAt * MINUTE
    const before = reads
    wake?.()
    await until(() => reads > before && sent().length === expected)

    expect(toasts.length).toBe(expected)
  })
}

test('/cache-note-test reports a sent notification', async ($, on) => {
  const { session, toasts, sent } = setup(on)

  const result = await $.command.run(TYPED)

  expect(result.text).toBe('Posted a test cache note. Sent the notification through PowerShell.')
  expect(sent().length).toBe(1)
  expect(toasts.length).toBe(1)
  expect(session.appended().length).toBe(1)
})

test('/cache-note-test says so when the notification tool fails', async ($, on) => {
  setup(on, { exitCode: 1 })

  const result = await $.command.run(TYPED)

  expect(result.text).toBe('Posted a test cache note. No desktop notification: the system tool failed.')
})

// The test kit cannot make session.append reject, so the order is what is checked.
test('the notification starts before the session note is attempted', async ($, on) => {
  const clock = mock.clock(on)
  const session = mock.session(on)
  const notesAtSend: number[] = []
  stubs(on, {
    native: () => {
      notesAtSend.push(session.appended().length)

      return { isSent: true, channel: 'client' }
    },
  })

  await reply($)
  await clock.advance(56 * MINUTE)

  expect(notesAtSend).toEqual([0])
  expect(session.appended().length).toBe(1)
})

test('the session note does not wait for a slow notification', async ($, on) => {
  let finish = () => {}
  const { clock, session } = setup(on, {
    native: () => new Promise<UiNotifyResult>(r => (finish = () => r({ isSent: true, channel: 'client' }))),
  })

  await reply($)
  await clock.advance(56 * MINUTE)

  expect(session.appended().length).toBe(1)
  finish()
})

test('states the local time the cache expires, with its UTC offset', async ($, on) => {
  const { clock, toasts } = setup(on)
  const expiry = new Date(clock.now() + 60 * MINUTE).toTimeString()
  const [, sign, hours, minutes] = expiry.match(/GMT([+-])(\d\d)(\d\d)/) ?? []

  await reply($)
  await clock.advance(51 * MINUTE)

  expect(toasts[0]).toContain(`before ${expiry.slice(0, 8)} (UTC${sign}${hours}:${minutes}),`)
})

for (const reason of ['disabled', 'refused'] as const) {
  test(`respects a ${reason} notification: no system pop-up`, async ($, on) => {
    const { clock, session, toasts, runs } = setup(on, { native: () => ({ isSent: false, reason }) })

    await reply($)
    await clock.advance(51 * MINUTE)

    expect(runs).toEqual([])
    expect(toasts.length).toBe(1)
    expect(session.appended().length).toBe(1)
  })
}

for (const [native, text] of [
  [{ isSent: true, channel: 'kitty' }, 'Sent the notification through Claude Code (kitty).'],
  [{ isSent: false, reason: 'disabled' }, 'No desktop notification: notifications are disabled.'],
  [{ isSent: false, reason: 'refused' }, 'No desktop notification: it was refused.'],
] as const) {
  test(`/cache-note-test reports: ${text}`, async ($, on) => {
    setup(on, { native: () => native })

    const result = await $.command.run(TYPED)

    expect(result.text).toBe(`Posted a test cache note. ${text}`)
  })
}

test('a five-minute cache keeps one note in the session, and warns every time', async ($, on) => {
  const { clock, session, toasts, sent } = setup(on)

  await reply($, 'five-minute')
  await clock.advance(4.5 * MINUTE)
  await reply($, 'five-minute')
  await clock.advance(4.5 * MINUTE)
  expect(sent().length).toBe(2)
  expect(toasts.length).toBe(2)
  expect(session.appended().length).toBe(1)

  // A new conversation gets its own note.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await reply($, 'five-minute')
  await clock.advance(4.5 * MINUTE)

  expect(session.appended().length).toBe(2)
})

test('a one-hour cache notes every warning', async ($, on) => {
  const { clock, session } = setup(on)

  await reply($)
  await clock.advance(51 * MINUTE)
  await reply($)
  await clock.advance(51 * MINUTE)

  expect(session.appended().length).toBe(2)
})

test('a five-minute cache is checked often enough to warn within 15 seconds', async ($, on) => {
  // The request takes 50 seconds, which puts the polls out of step with the warning time.
  let arrives = () => Promise.resolve()
  const { clock, sent } = setup(on, { during: () => arrives() })
  arrives = () => clock.sleep(50 * 1000)

  const pending = request($, 'five-minute')
  await clock.advance(50 * 1000)
  await pending
  await $.turn.complete(DONE)
  // Due at 4:00; now 4:05.
  await clock.advance(195 * 1000)

  expect(sent().length).toBe(1)
})

test('warns at once when the warning time has passed by the end of the reply', async ($, on) => {
  let arrives = () => Promise.resolve()
  const { clock, sent } = setup(on, { during: () => arrives() })
  arrives = () => clock.sleep(52 * MINUTE)

  const pending = request($, 'one-hour')
  await clock.advance(52 * MINUTE)
  await pending
  await $.turn.complete(DONE)

  await until(() => sent().length === 1)
})

test('a poll still reading the time when a new reply lands sends nothing', async ($, on) => {
  const { toasts } = stubs(on)
  mock.session(on)
  let now = 0
  let reads = 0
  let isHolding = false
  let release: (() => void) | undefined
  const wakes: (() => void)[] = []
  on('clock.now', async () => {
    reads += 1
    if (isHolding) {
      isHolding = false
      await new Promise<void>(r => (release = r))
    }

    return { value: now }
  })
  on('clock.every', () => new Promise<{ value: undefined }>(r => wakes.push(() => r({ value: undefined }))))

  await reply($)
  await until(() => wakes.length === 1 && reads >= 2)
  now = 51 * MINUTE
  isHolding = true
  wakes[0]?.()
  await until(() => release !== undefined)

  // The new countdown starts while the old poll is still waiting for the time.
  await reply($)
  await until(() => wakes.length === 2)
  release?.()
  for (let i = 0; i < 1000; i++) await Promise.resolve()
  expect(toasts).toEqual([])

  now = 102 * MINUTE
  wakes[1]?.()
  await until(() => toasts.length === 1)
})
