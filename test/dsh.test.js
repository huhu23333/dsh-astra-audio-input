import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { basename, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import * as plugin from '../index.js'
import { modelId } from '../audio.js'

function wav(hz) {
  const b = Buffer.alloc(1644)
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(b.length - 44, 40)
  for (let i = 0; i < 800; i++) b.writeInt16LE(Math.round(8192 * Math.sin(2 * Math.PI * i * hz / 8000)), 44 + 2 * i)
  return b
}

function frames(responses) {
  const item = { type: 'message', role: 'assistant', id: 'msg_test', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }
  return (responses ? [
    { type: 'response.created', response: { id: 'resp_test' } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_test', status: 'completed', output: [item], usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 } } },
  ] : [
    { choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, '[DONE]',
  ]).map(event => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join('')
}

const root = process.env.DSH_CHECKOUT
test('DSH prepared calls → pi-ai → loopback HTTP, simultaneous sessions and unload', {
  skip: !root && 'Set DSH_CHECKOUT to a built DSH checkout', timeout: 20000,
}, async t => {
  const fromDsh = createRequire(resolve(root, 'packages/llm/llm-pi-ai/package.json'))
  const load = name => import(fromDsh.resolve(`@deepseek-ai/${name}`))
  const { Context } = await load('cordis')
  const { AttachmentStore } = await load('dsh-attachment')
  const { default: Runtime, createUserMessage } = await load('dsh-llm')
  const pi = await load('dsh-llm-pi-ai')
  const requests = []
  const server = createServer(async (req, res) => {
    let json = ''
    for await (const chunk of req) json += chunk
    requests.push(JSON.parse(json))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(frames(req.url.endsWith('/responses')))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const ctx = new Context()
  const key = 'DSH_ASTRA_LOOPBACK_TEST_KEY'
  process.env[key] = 'test-only'
  t.after(async () => {
    delete process.env[key]
    server.closeAllConnections()
    await new Promise(done => server.close(done))
    await ctx.fiber.dispose()
  })
  const data = new Map()
  function file(name, bytes) {
    const attachmentId = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
    data.set(attachmentId, bytes)
    return { type: 'file', attachment: { name, bytes: bytes.length, attachmentId } }
  }
  class Store extends AttachmentStore {
    async *readFileStream(ref) {
      const b = data.get(ref.attachmentId)
      yield b.subarray(0, 17)
      await new Promise(done => setImmediate(done))
      yield b.subarray(17)
    }
    imageHostPath() { return undefined }
    async readImageRequest(ref) {
      return { attachment: ref, data: Buffer.from([42]), bytes: 1, mediaType: 'image/png', width: 1, height: 1, variantId: ref.attachmentId }
    }
  }
  await ctx.plugin(Runtime)
  await ctx.plugin(Store)
  const provider = api => ({ api, baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKeyEnv: key,
    cacheRetention: 'none', models: [{ id: modelId, input: ['text', 'image'] }, { id: 'custom-audio' }, { id: 'other' }] })
  await ctx.plugin(pi, { providers: { resp: provider('openai-responses'), chat: provider('openai-completions') } })
  const fiber = await ctx.plugin(plugin, { maxBytes: 4096 })
  const adapter = ctx.llm.registration('resp').adapter
  const original = adapter.streamWithSnapshot
  const img = { type: 'image', attachment: { attachmentId: `sha256:${'a'.repeat(64)}`, width: 1, height: 1, bytes: 1, mediaType: 'image/png' } }
  async function send(route, content, sessionId, model = modelId, purpose) {
    const messages = [createUserMessage({ source: { kind: 'user' }, content })]
    const before = JSON.stringify(messages)
    const prepared = await ctx.llm.prepareCall({ provider: route, model })
    const chunks = await Array.fromAsync(prepared.stream(Object.freeze({ ...prepared.config, messages, sessionId, purpose,
      tools: [{ name: 'lookup', description: 'Lookup', parameters: { type: 'object', properties: {} } }] })))
    assert.equal(JSON.stringify(messages), before)
    return chunks.at(-1).reason
  }
  const one = file('一.astra.WAV', wav(440))
  const two = file('two.astra.wav', wav(880))
  const prompt = { type: 'text', text: 'compare' }
  const results = await Promise.all([
    send('resp', [one, img, two, prompt], 's1'), send('chat', [two, prompt], 's2'),
    send('resp', [file('plain.wav', wav(440)), prompt], 's3'), send('resp', [one, prompt], 's4', 'other'),
    send('resp', [one, prompt], 's5', modelId, 'session-title'),
  ])
  for (const result of results) assert.deepEqual(result, { kind: 'stop' })
  assert.equal(requests.length, 5)
  const audio = requests.filter(r => JSON.stringify(r).includes('input_audio'))
  assert.equal(audio.length, 2)
  for (const request of audio) {
    const parts = (request.input ?? request.messages).find(m => m.role === 'user').content
    const clips = parts.filter(p => p.type === 'input_audio')
    if (request.input) {
      assert.deepEqual(clips, [440, 880].map(hz => ({ type: 'input_audio', audio_url: `data:audio/wav;base64,${wav(hz).toString('base64')}` })))
    } else {
      assert.deepEqual(clips, [{ type: 'input_audio', input_audio: { format: 'wav', data: wav(880).toString('base64') } }])
    }
    if (request.input) assert.deepEqual(parts.filter(p => p.type !== 'input_text').map(p => p.type), ['input_audio', 'input_image', 'input_audio'])
    assert.equal(request.tools.length, 1)
    assert.match(JSON.stringify(parts), /compare/)
    assert.doesNotMatch(JSON.stringify(parts), /__astra_|verbatim read-only/)
  }
  const bad = await send('resp', [file('bad.astra.wav', Buffer.from('bad'))], 's6')
  assert.equal(bad.kind, 'error')
  assert.equal(requests.length, 5)
  await fiber.dispose()
  assert.equal(adapter.streamWithSnapshot, original)
  await send('resp', [one, prompt], 's7')
  assert.equal(requests.length, 6)
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /input_audio/)

  const custom = await ctx.plugin(plugin, { enabledModels: ['custom-audio'] })
  for (const route of ['resp', 'chat']) {
    assert.deepEqual(await send(route, [one, prompt], 's8', 'custom-audio'), { kind: 'stop' })
    assert.match(JSON.stringify(requests.at(-1)), /input_audio/)
    assert.deepEqual(await send(route, [one, prompt], 's9'), { kind: 'stop' })
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /input_audio/)
  }
  await custom.dispose()
  const disabled = await ctx.plugin(plugin, { enabledModels: [] })
  assert.deepEqual(await send('resp', [one, prompt], 's10'), { kind: 'stop' })
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /input_audio/)
  await disabled.dispose()
})

test('native DSH tool → durable message → workspace recovery → pi-ai HTTP', {
  skip: !root && 'Set DSH_CHECKOUT to a built DSH checkout', timeout: 20000,
}, async t => {
  const fromDsh = createRequire(resolve(root, 'packages/llm/llm-pi-ai/package.json'))
  const { Context } = await import(fromDsh.resolve('@deepseek-ai/cordis'))
  const load = name => {
    const file = resolve(root, 'packages', name, 'lib/index.js')
    return import(pathToFileURL(existsSync(file) ? file : fromDsh.resolve('@deepseek-ai/dsh-' + basename(name))))
  }
  const dir = await mkdtemp(resolve(tmpdir(), 'astra-native-'))
  const ctx = new Context()
  const requests = []
  const server = createServer(async (req, res) => {
    let json = ''
    for await (const chunk of req) json += chunk
    requests.push(JSON.parse(json))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(frames(true))
  })
  const key = 'DSH_ASTRA_NATIVE_TEST_KEY'
  process.env[key] = 'test-only'
  t.after(async () => {
    delete process.env[key]
    server.closeAllConnections()
    await new Promise(done => server.close(done))
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const mount = async (p, config = {}) => {
    const mod = await load(p)
    return ctx.plugin(mod.default ?? mod, config)
  }
  const sessions = await load('core/session')
  const modern = !sessions.default
  let createSession
  if (modern) {
    const { ArraySessionData, SessionDataService } = await load('core/session-data')
    await ctx.plugin(SessionDataService)
    await mount('core/session-store')
    createSession = (id, { meta, seed }) => {
      const log = sessions.checkSessionLog(id, sessions.buildSessionHeader(id, meta), seed, undefined, 'snapshot')
      const session = ctx.sessions.prepare(new ArraySessionData(log, ctx.sessionData), { mode: 'create' })
      ctx.sessions.enter(session)
      ctx.sessions.announce(session)
      return session
    }
  } else {
    await mount('core/session')
    createSession = (id, options) => ctx.sessions.create(id, options)
  }
  for (const p of ['session/session-projection', 'core/system-prompt', 'core/tools', 'llm/llm']) await mount(p)
  await mount(modern ? 'core/tool-registry-native' : 'core/tool-executor-native')
  await mount('sandbox/sandbox-policy', { mode: 'workspace-write' })
  await mount('fs/fs-sandbox', { cwd: dir })
  await mount('session/working-directory')
  await mount('attachment/attachment-local', { dshHome: resolve(dir, 'home') })
  await mount('llm/llm-pi-ai', { providers: { mock: { api: 'openai-responses', baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKeyEnv: key, models: [{ id: modelId }] } } })
  const session = createSession('test-audio', { meta: { cwd: dir } })
  const signal = new AbortController().signal
  const modelSelection = { provider: 'mock', model: modelId }
  let selection = { ...modelSelection, model: 'other' }
  const agent = { id: session.id, session, ctx, model: { current: () => selection } }
  const fiber = await ctx.plugin(plugin, { maxBytes: 65536 })
  let toolSet, tools
  if (modern) {
    const { projectToolSchema } = await load('core/tools')
    assert.equal(ctx.tools.get('read_audio', agent), undefined)
    assert.deepEqual(ctx.tools.getAll(agent), [])
    selection = modelSelection
    tools = ctx.tools.getAll(agent).map(tool => projectToolSchema(tool, false))
  } else {
    const inactive = await ctx.tools.resolve({ agent, signal, modelSelection: selection })
    assert.equal(ctx.tools.executable('read_audio', agent, inactive), undefined)
    inactive.dispose()
    selection = modelSelection
    toolSet = await ctx.tools.resolve({ agent, signal, modelSelection })
    t.after(() => toolSet.dispose())
    tools = ctx.tools.schemas(agent, toolSet)
  }
  assert.deepEqual(tools.map(t => t.name), ['read_audio'])
  const source = resolve(dir, 'song.wav')
  async function capture(id, hz) {
    await writeFile(source, wav(hz))
    const batch = await ctx.tools.execute({ agent, toolSet, signal, calls: [
      { type: 'tool-call', id, name: 'read_audio', arguments: JSON.stringify({ file_path: 'song.wav' }) },
    ] })
    const result = batch.results[0].result
    assert.equal(result.isError, false, JSON.stringify(result.error))
    assert.equal(batch.additionalContexts.length, 1)
    const message = batch.additionalContexts[0]
    assert.equal(message.source.callId, id)
    session.append('user/message', message, { surfaceOp: 'append' })
    return message.content.find(b => b.type === 'file').attachment
  }
  if (modern) {
    selection = { ...modelSelection, model: 'other' }
    await writeFile(source, wav(330))
    const rejected = await ctx.tools.execute({ agent, signal, calls: [
      { type: 'tool-call', id: 'disabled', name: 'read_audio', arguments: JSON.stringify({ file_path: 'song.wav' }) },
    ] })
    assert.equal(rejected.results[0].result.isError, true)
    assert.deepEqual(rejected.additionalContexts, [])
    assert.equal(existsSync(resolve(dir, '.dsh/astra-audio')), false)
    selection = modelSelection
  }
  const a = await capture('call-1', 440)
  await capture('call-2', 880)
  await rm(source)
  const replay = createSession('replay-audio', { seed: JSON.parse(JSON.stringify(session.snapshotEvents())), meta: { cwd: dir } })
  async function send(sess) {
    const prepared = await ctx.llm.prepareCall(modelSelection)
    const chunks = await Array.fromAsync(prepared.stream({ ...prepared.config, messages: sess.deriveMessages(), sessionId: sess.id, tools, signal }))
    assert.deepEqual(chunks.at(-1).reason, { kind: 'stop' })
    const request = requests.at(-1)
    assert.equal(request.tools[0].name, 'read_audio')
    return request.input.filter(m => m.role === 'user').flatMap(m => m.content.filter(p => p.type === 'input_audio').map(p => p.audio_url))
  }
  const expected = [440, 880].map(hz => `data:audio/wav;base64,${wav(hz).toString('base64')}`)
  assert.deepEqual(await send(replay), expected)
  const first = resolve(dir, '.dsh/astra-audio', a.attachmentId.slice(7) + '.wav')
  await writeFile(first, wav(660))
  assert.deepEqual(await send(replay), expected, 'tampered cache must fall back to DSH bytes')
  await writeFile(first, wav(440))
  const alias = ctx.attachments.fileHostPath(a)
  assert(alias.startsWith(resolve(dir, 'home') + '/'))
  await rm(alias)
  assert.deepEqual(await send(replay), expected, 'workspace must recover missing attachment')
  const user = createSession('upload', { meta: { cwd: dir } })
  const ref = await ctx.attachments.saveFile({ name: 'manual.astra.wav', data: wav(220) })
  user.append('user/message', { id: 'm', source: { kind: 'user' }, role: 'user', content: [{ type: 'file', attachment: ref }] }, { surfaceOp: 'append' })
  assert.equal((await send(user)).length, 1)
  assert.deepEqual(await readFile(resolve(dir, '.dsh/astra-audio', ref.attachmentId.slice(7) + '.wav')), wav(220))
  await fiber.dispose()
  assert.equal(ctx.tools.get('read_audio', agent), undefined)
})
