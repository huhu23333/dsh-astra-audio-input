import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir, symlink, rm, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, resolve, relative, sep, isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { defineReadAudioTool, registerReadAudioTool } from '../read-audio.js'
import { modelId, selectAudio, prepareAudio } from '../audio.js'

const sample = await readFile(new URL('../astra-check.wav', import.meta.url))
const sha = b => createHash('sha256').update(b).digest('hex')
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0
async function fixture(t, config = {}) {
  const dir = await mkdtemp(resolve(tmpdir(), 'astra-tool-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cwd = resolve(dir, 'work')
  await mkdir(cwd)
  await writeFile(resolve(cwd, 'music.wav'), sample)
  const saved = new Map()
  const messages = []
  const policy = { workspaceRoot: cwd, mode: 'workspace-write' }
  const fs = {
    async resolve(path, { cwd: base = cwd } = {}) {
      const displayPath = resolve(base, path)
      return { displayPath, path: await realpath(displayPath).catch(() => displayPath) }
    },
    processPath: t => t.path, processPathFromHostPath: p => p,
    contains(a, b) {
      const p = relative(a.path, b.path)
      return !isAbsolute(p) && p !== '..' && !p.startsWith(`..${sep}`)
    },
    async stat(target) {
      const { stat } = await import('node:fs/promises')
      const info = await stat(target.path)
      return { type: info.isFile() ? 'file' : 'directory', size: info.size }
    },
    async readBytes(target, signal, max) {
      const b = await readFile(target.path, { signal })
      assert(b.length <= max)
      return b
    },
  }
  const attachments = {
    async saveFile({ name, data }) {
      const attachmentId = `sha256:${sha(data)}`
      saved.set(attachmentId, Buffer.from(data))
      return { name, attachmentId, bytes: data.length }
    },
    async *readFileStream(ref) { yield saved.get(ref.attachmentId) },
  }
  const ctx = { fs, attachments, sandboxPolicy: { resolve: () => policy }, get(key) { return this[key] } }
  const session = { id: 's1', header: { cwd } }
  const agent = { session, model: { current: () => ({ provider: 'test', model: modelId }) } }
  const tool = defineReadAudioTool(ctx, config)
  const run = (args, signal = new AbortController().signal) => tool.execute(args, {
    agent, signal, callId: 'call', deferContext: m => messages.push(m),
  })
  return { dir, cwd, ctx, run, messages, policy, agent, session, attachments }
}

test('registry and executor use the current model, including after settings changes', async t => {
  let ids = [modelId]
  const config = { enabledModels: { get: () => ids } }
  const { ctx, agent, run, dir, messages } = await fixture(t, config)
  let registry
  ctx.tools = { include(source) { registry = source } }
  registerReadAudioTool(ctx, config)
  const tool = registry.get('read_audio', agent)
  assert.equal(tool.name, 'read_audio')
  assert.deepEqual(registry.getAll(agent), [tool])
  assert.equal(registry.get('unrelated', agent), undefined)
  assert.deepEqual(registry.getAll(), [])
  agent.model.current = () => ({ provider: 'test', model: 'custom' })
  assert.equal(registry.get('read_audio', agent), undefined)
  await assert.rejects(run({ file_path: 'music.wav' }), /not enabled/)
  assert.equal(messages.length, 0)
  assert.deepEqual(await readdir(dir), ['work'])
  ids = ['custom']
  assert.equal(registry.get('read_audio', agent), tool)
  await run({ file_path: 'music.wav' })
  ids = []
  assert.deepEqual(registry.getAll(agent), [])
  await assert.rejects(run({ file_path: 'music.wav' }), /not enabled/)
  agent.model.current = () => undefined
  await assert.rejects(run({ file_path: 'music.wav' }), /not enabled/)
  assert.equal(messages.length, 1)
})

test('workspace snapshots preserve the exact old and new bytes on replay', async t => {
  const { run, cwd, messages, attachments } = await fixture(t)
  const first = await run({ file_path: 'music.wav' })
  const snapshot = first.files[0].path
  assert.equal(resolve(cwd, snapshot), resolve(cwd, '.dsh/astra-audio', `${sha(sample)}.wav`))
  const newer = Buffer.from(sample)
  newer[904] ^= 1
  await writeFile(resolve(cwd, 'music.wav'), newer)
  const second = await run({ file_path: 'music.wav' })
  assert.notEqual(second.files[0].path, snapshot)
  await rm(resolve(cwd, 'music.wav'))
  assert.deepEqual(await readFile(resolve(cwd, snapshot)), sample)
  const files = selectAudio({ model: modelId, messages: JSON.parse(JSON.stringify(messages)) })
  assert.equal(files.length, 2)
  const parts = await prepareAudio(files, attachments, 2 * sample.length, undefined, 'openai-completions')
  assert.deepEqual(files.map(f => parts.get(f).input_audio.data), [sample, newer].map(b => b.toString('base64')))
})

test('deferred attachments are recognized without trusting text or unrelated tools', () => {
  const msg = { role: 'user', id: '1', source: { kind: 'astra-audio', callId: 'c' }, content: [
    { type: 'file', attachment: { name: 'x.astra.wav', attachmentId: `sha256:${sha(sample)}`, bytes: sample.length } },
  ] }
  assert.equal(selectAudio({ model: modelId, messages: [msg] }).length, 1)
  for (const kind of ['tool', 'model', 'other']) assert.deepEqual(selectAudio({ model: modelId, messages: [{ ...msg, source: { kind } }] }), [])
})

test('accept empty unused selectors from structured tool clients', async t => {
  const { run, messages } = await fixture(t)
  await run({ file_path: 'music.wav', file_paths: [], files: [], start_seconds: 0 })
  await run({ file_path: '', file_paths: ['music.wav'], files: [] })
  await run({ file_path: '', file_paths: [], files: [{ file_path: 'music.wav' }], start_seconds: 0 })
  assert.equal(messages.length, 3)
  await assert.rejects(run({ file_path: '', file_paths: [], files: [] }))
  await assert.rejects(run({ file_path: 'music.wav', file_paths: ['other.wav'], files: [] }))
})

test('batch order, deduplication and no partial context on aggregate overflow', async t => {
  const { run, cwd, messages } = await fixture(t, { maxBytes: 2 * sample.length })
  const results = await Promise.all([run({ file_paths: ['music.wav', 'music.wav'] }), run({ file_path: 'music.wav' })])
  assert.equal(new Set(results.flatMap(r => r.files.map(f => f.path))).size, 1)
  assert.equal((await readdir(resolve(cwd, '.dsh/astra-audio'))).filter(name => name.endsWith('.wav')).length, 1)
  assert.equal(messages.find(m => m.content.filter(x => x.type === 'file').length === 2)?.role, 'user')
  await assert.rejects(run({ file_paths: Array(3).fill('music.wav') }))
  assert.equal(messages.length, 2)
})

test('clips are playable WAVs cut from the requested position', { skip: !ffmpeg }, async t => {
  const { run, cwd, messages } = await fixture(t)
  const result = await run({ files: [{ file_path: 'music.wav', start_seconds: 0.7, duration_seconds: 0.2 }, { file_path: 'music.wav' }] })
  const b = await readFile(resolve(cwd, result.files[0].path))
  assert.equal(b.toString('ascii', 0, 4), 'RIFF')
  assert.equal(b.readUInt32LE(4), b.length - 8)
  assert.equal(b.length - 44, 0.2 * b.readUInt32LE(28))
  let crossings = 0
  for (let i = 44, step = b.readUInt16LE(32); i + step < b.length; i += step) if (b.readInt16LE(i) <= 0 && b.readInt16LE(i + step) > 0) crossings++
  assert(Math.abs(crossings / 0.2 - 880) < 10)
  assert.equal(basename(result.files[1].path), `${sha(sample)}.wav`)
  await assert.rejects(run({ file_path: 'music.wav', start_seconds: 60, duration_seconds: 1 }))
  assert.equal(messages.length, 1)
})

test('FFmpeg converts FLAC, Opus, AAC and Chat M4A into self-contained snapshots', { skip: !ffmpeg }, async t => {
  const config = { enabledModels: ['custom-audio'] }
  const { run, cwd, ctx, agent } = await fixture(t, config)
  agent.model.current = () => ({ provider: 'chat', model: 'custom-audio' })
  ctx.llm = { registration: () => ({ adapter: { current: () => ({ models: {
    getModel: (provider, model) => provider === 'chat' && model === 'custom-audio' ? { api: 'openai-completions' } : undefined,
  } }) } }) }
  for (const ext of ['flac', 'opus', 'aac', 'm4a']) {
    const file_path = `sample.${ext}`
    const encoded = spawnSync('ffmpeg', ['-v', 'error', '-i', 'music.wav', file_path], { cwd, timeout: 5000 })
    assert.equal(encoded.status, 0, encoded.stderr.toString())
    const result = await run({ file_path })
    const b = await readFile(resolve(cwd, result.files[0].path))
    assert.equal(result.files[0].format, 'wav')
    assert.equal(b.readUInt32LE(4), b.length - 8)
  }
})

test('reject invalid input, outside paths, read-only writes, symlinks and cancellation', async t => {
  const { dir, cwd, run, messages, policy } = await fixture(t)
  await writeFile(resolve(dir, 'outside.wav'), sample)
  await symlink(resolve(dir, 'outside.wav'), resolve(cwd, 'link.wav'))
  await writeFile(resolve(cwd, 'bad.wav'), 'not audio')
  for (const args of [{}, { files: [] }, { file_path: 'music.wav', file_paths: ['music.wav'] },
    { file_path: 'music.wav', duration_seconds: 0 }, { file_path: 'music.wav', start_seconds: -1 },
    { file_path: 'bad.wav' }, { file_path: '../outside.wav' }, { file_path: 'link.wav' }]) await assert.rejects(run(args))
  await assert.rejects(run({ file_path: 'music.wav' }, AbortSignal.abort()))
  policy.mode = 'read-only'
  await assert.rejects(run({ file_path: 'music.wav' }), /read-only/)
  policy.mode = 'workspace-write'
  await symlink(dir, resolve(cwd, '.dsh'))
  await assert.rejects(run({ file_path: 'music.wav' }))
  assert.equal(messages.length, 0)
  assert.deepEqual((await readdir(dir)).sort(), ['outside.wav', 'work'])
})
