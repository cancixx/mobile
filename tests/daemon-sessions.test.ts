type Suite = {
  gen: typeof import('@/lib/gen')
  runs: typeof import('@/lib/runs')
}

type Paired = Suite & { runId: string; urls: string[] }

const ORIGIN = 'http://127.0.0.1:3690'
const realFetch = globalThis.fetch

function fresh(): Suite {
  jest.resetModules()
  return {
    gen: require('@/lib/gen') as typeof import('@/lib/gen'),
    runs: require('@/lib/runs') as typeof import('@/lib/runs'),
  }
}

function jsonReply(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response
}

// A paired desktop: the daemon admits one coding run, so sync() has a live run
// to settle, and then answers the session list with whatever the case says.
async function paired(reply: (url: string) => Response): Promise<Paired> {
  const pair = fresh()
  pair.gen.setEndpoint(ORIGIN)
  const urls: string[] = []
  globalThis.fetch = jest.fn(async (input) => {
    const url = String(input)
    urls.push(url)
    if (url.endsWith('/v1/agent/coding')) return jsonReply(202, { sessionId: 'dev_7' })
    return reply(url)
  }) as unknown as typeof fetch
  const out = await pair.gen.start({ prompt: 'pair the desktop session' })
  if (out.kind !== 'ok') throw new Error('expected the daemon to admit the run')
  return { ...pair, runId: out.value.runId, urls }
}

function listed(list: unknown): (url: string) => Response {
  return () => jsonReply(200, { sessions: list })
}

afterEach(() => {
  globalThis.fetch = realFetch
})

test('a failed hanzod session ends its run instead of leaving a phantom live row and an armed PiP', async () => {
  const pair = await paired(listed([{ id: 'dev_7', workspace: '~/src/hanzo', status: 'failed', updated_at: 1_700_000_000 }]))

  const loaded = await pair.gen.sync()
  expect(loaded.kind).toBe('ok')
  if (loaded.kind !== 'ok') throw new Error('expected ok')
  expect(loaded.sessions[0]).toEqual({
    id: 'dev_7',
    title: '~/src/hanzo',
    status: 'error',
    at: 1_700_000_000_000,
  })
  expect(pair.runs.live()).toEqual([])
  expect(pair.runs.history()[0]).toMatchObject({ id: pair.runId, done: true, phase: 'error' })
})

test('every state word the estate uses settles or keeps a hanzod run exactly as the cloud list does', async () => {
  const cases: Array<[string, string, 'live' | 'done' | 'error']> = [
    ['active', 'running', 'live'],
    ['in_progress', 'running', 'live'],
    ['started', 'running', 'live'],
    ['working', 'running', 'live'],
    ['complete', 'done', 'done'],
    ['completed', 'done', 'done'],
    ['finished', 'done', 'done'],
    ['succeeded', 'done', 'done'],
    ['failed', 'error', 'error'],
    ['errored', 'error', 'error'],
    ['paused', 'paused', 'live'],
  ]
  for (const [word, expected, fate] of cases) {
    const pair = await paired(listed([{ id: 'dev_7', title: 'Mobile pairing', status: word }]))

    const loaded = await pair.gen.sync()
    if (loaded.kind !== 'ok') throw new Error(`expected ok for ${word}`)
    expect(loaded.sessions[0]?.status).toBe(expected)
    if (fate === 'live') {
      expect(pair.runs.live().map((run) => run.phase)).toEqual([expected])
      expect(pair.runs.history()).toEqual([])
    } else {
      expect(pair.runs.live()).toEqual([])
      expect(pair.runs.history()[0]).toMatchObject({ done: true, phase: fate })
    }
  }
})

test('an unsaid hanzod status reads running and an unrecognized word passes through verbatim', async () => {
  const pair = await paired(listed([{ id: 'dev_7' }, { id: 'dev_8', status: 'queued' }, { id: 'dev_9', status: '' }]))

  const loaded = await pair.gen.sync()
  if (loaded.kind !== 'ok') throw new Error('expected ok')
  expect(loaded.sessions.map((session) => session.status)).toEqual(['running', 'queued', 'running'])
})

test('hanzod timestamps read as ms epoch from seconds, milliseconds or ISO prose, and stay absent when unsaid', async () => {
  const pair = await paired(
    listed([
      { id: 'dev_1', updated_at: 1_700_000_000 },
      { id: 'dev_2', updatedAt: 1_700_000_000_123 },
      { id: 'dev_3', createdAt: '2023-11-14T22:13:20Z' },
      { id: 'dev_4', startedAt: 'not a date' },
      { id: 'dev_5' },
    ])
  )

  const loaded = await pair.gen.sync()
  if (loaded.kind !== 'ok') throw new Error('expected ok')
  expect(loaded.sessions.map((session) => session.at)).toEqual([
    1_700_000_000_000,
    1_700_000_000_123,
    Date.parse('2023-11-14T22:13:20Z'),
    undefined,
    undefined,
  ])
})

test('the /v1/agents/sessions 404 fallback to /v1/dev/sessions normalizes identically', async () => {
  const pair = await paired((url) =>
    url.endsWith('/v1/agents/sessions')
      ? jsonReply(404, { error: 'not mounted' })
      : jsonReply(200, { sessions: [{ id: 'dev_7', label: 'cargo clippy', status: 'succeeded' }] })
  )

  const loaded = await pair.gen.sync()
  if (loaded.kind !== 'ok') throw new Error('expected ok')
  expect(loaded.sessions[0]).toMatchObject({ id: 'dev_7', title: 'cargo clippy', status: 'done' })
  expect(pair.urls).toEqual([
    `${ORIGIN}/v1/agent/coding`,
    `${ORIGIN}/v1/agents/sessions`,
    `${ORIGIN}/v1/dev/sessions`,
  ])
  expect(pair.runs.live()).toEqual([])
})

test('id-less hanzod rows keep the dev_ prefix, so they stay steerable against the local daemon', async () => {
  const pair = await paired(listed([{ workspace: '~/src/hanzo' }]))

  const loaded = await pair.gen.sync()
  if (loaded.kind !== 'ok') throw new Error('expected ok')
  expect(loaded.sessions[0]).toMatchObject({ id: 'dev_0', title: '~/src/hanzo', status: 'running' })

  const steered: string[] = []
  globalThis.fetch = jest.fn(async (input) => {
    steered.push(String(input))
    return jsonReply(200, { outcome: 'complete', text: 'done' })
  }) as unknown as typeof fetch
  await expect(pair.gen.steer('dev_0', 'run the tests')).resolves.toEqual({
    kind: 'ok',
    value: { session: 'dev_0', output: 'done' },
  })
  expect(steered).toEqual([`${ORIGIN}/v1/dev/sessions/dev_0/turns`])
})

test('a refused or unreachable hanzod speaks through refusal() and leaves the live run standing', async () => {
  const pair = await paired(() => jsonReply(403, { error: { message: 'Folder not granted' } }))

  await expect(pair.gen.sync()).resolves.toEqual({
    kind: 'refused',
    refusal: { kind: 'permission', message: 'Folder not granted' },
  })
  expect(pair.runs.live().map((run) => run.id)).toEqual([pair.runId])

  globalThis.fetch = jest.fn(async () => {
    throw new Error('ECONNREFUSED')
  }) as unknown as typeof fetch
  await expect(pair.gen.sync()).resolves.toEqual({
    kind: 'refused',
    refusal: { kind: 'service', message: `Could not reach ${ORIGIN}. Check the connection and pull to retry.` },
  })
  expect(pair.runs.live().map((run) => run.id)).toEqual([pair.runId])
})

test('a malformed hanzod body degrades to an empty list rather than throwing', async () => {
  const pair = await paired(() => jsonReply(200, { sessions: 'not a list' }))
  await expect(pair.gen.sync()).resolves.toEqual({ kind: 'ok', sessions: [] })

  globalThis.fetch = jest.fn(async () => jsonReply(200, null)) as unknown as typeof fetch
  await expect(pair.gen.sync()).resolves.toEqual({ kind: 'ok', sessions: [] })
})
