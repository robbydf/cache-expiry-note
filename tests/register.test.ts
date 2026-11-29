import { expect, mock, test } from 'claude-code/testing'

const RAN = { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
const DONE = { reason: 'answer', answer: 'ok', durationMs: 1 } as const

const CASES = [
  { name: 'Windows', env: { OS: 'Windows_NT' }, uname: '', tool: 'powershell.exe' },
  { name: 'macOS', env: {}, uname: 'Darwin\n', tool: 'osascript' },
  { name: 'Linux', env: {}, uname: 'Linux\n', tool: 'notify-send' },
]

for (const { name, env, uname, tool } of CASES) {
  test(`warns once after 55 idle minutes on ${name}`, async ($, on) => {
    const clock = mock.clock(on)
    mock.env(on, env)
    const ran: string[] = []
    on('process.run', (_, e) => {
      ran.push(e.argv[0] ?? '')

      return { value: e.argv[0] === 'uname' ? { ...RAN, stdout: uname } : RAN }
    })
    on('turn.complete', () => ({ text: 'ok' }))
    on('ui.toast', () => ({ value: undefined }))

    await $.turn.complete(DONE)
    await clock.advance(54 * 60 * 1000)
    expect(ran).toEqual([])
    await clock.advance(2 * 60 * 1000)

    expect(ran.filter(c => c !== 'uname')).toEqual([tool])
  })
}

test('a new turn cancels the warning', async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, { OS: 'Windows_NT' })
  const ran: string[] = []
  on('process.run', (_, e) => {
    ran.push(e.argv[0] ?? '')

    return { value: RAN }
  })
  on('turn.complete', () => ({ text: 'ok' }))
  on('ui.toast', () => ({ value: undefined }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  await $.turn.complete(DONE)
  await $.turn.start({ turnId: 't2', text: 'hi' })
  await clock.advance(70 * 60 * 1000)

  expect(ran).toEqual([])
})

test('a subagent turn leaves the warning pending', async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, { OS: 'Windows_NT' })
  const ran: string[] = []
  on('process.run', (_, e) => {
    ran.push(e.argv[0] ?? '')

    return { value: RAN }
  })
  on('turn.complete', () => ({ text: 'ok' }))
  on('ui.toast', () => ({ value: undefined }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  await $.turn.complete(DONE)
  await $.turn.start({ turnId: 't2', text: 'go', agentId: 'a1' })
  await clock.advance(56 * 60 * 1000)

  expect(ran).toEqual(['powershell.exe'])
})
