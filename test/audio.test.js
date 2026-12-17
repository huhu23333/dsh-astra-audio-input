import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { modelId, selectAudio, prepareAudio, markProjected, withAudio } from '../audio.js'

const source = { kind: 'user' }
const user = (id, ...content) => ({ id, source, role: 'user', content })
const file = (name, bytes = 12) => ({ type: 'file', attachment: { name, bytes } })
const text = text => ({ type: 'text', text })
const options = (...messages) => ({ model: modelId, messages })
const clip = file('sound.astra.MP3')
const bytes = Buffer.from('ID3abcdefghi')
const store = { async *readFileStream() { yield bytes } }
const files = selectAudio(options(user('u', clip)))

test('only actual user attachments for Astra opt in, including after session replay', () => {
  const request = options(user('a', text('sound.astra.mp3'), file('ordinary.mp3'), file('fake.astra.wav.zip')),
    { ...user('b', clip), role: 'tool' }, { ...user('c', clip), source: { kind: 'model' } }, user('d', clip))
  assert.deepEqual(selectAudio(JSON.parse(JSON.stringify(request))).map(f => f.id), ['d'])
  assert.deepEqual(selectAudio({ ...request, purpose: 'compaction' }), [])
  assert.deepEqual(selectAudio({ ...request, model: 'other' }), [])
})

test('configured IDs opt in exactly and an empty list disables all audio', () => {
  const request = { ...options(user('u', clip)), model: 'vendor/custom' }
  const config = { enabledModels: [modelId, 'vendor/custom'] }
  assert.equal(selectAudio(request, config).length, 1)
  assert.equal(selectAudio({ ...request, model: modelId }, config).length, 1)
  for (const model of ['custom', 'vendor/CUSTOM', 'vendor/custom-extra']) {
    assert.deepEqual(selectAudio({ ...request, model }, config), [])
  }
  assert.deepEqual(selectAudio(request, { enabledModels: [] }), [])
  assert.deepEqual(selectAudio({ ...request, purpose: 'session-title' }, config), [])
  assert.deepEqual(selectAudio(options(user('u', clip)), { enabledModels: ['vendor/custom'] }), [])
})

test('current turn wins budget, older files are explicitly omitted', async () => {
  const list = selectAudio(options(user('a', clip), user('b', clip)))
  const result = await prepareAudio(list, store, 12, undefined, 'openai-completions')
  assert.deepEqual([...result.keys()], [list[1]])
  assert.deepEqual(result.get(list[1]).input_audio, { data: bytes.toString('base64'), format: 'mp3' })
  const marked = markProjected(options(user('a', text('file')), user('b', text('file'))), list, result, { fileRequestText: () => 'file' })
  assert.match(marked.request.messages[0].content[0].text, /omitted/)
  await assert.rejects(prepareAudio(selectAudio(options(user('c', clip, clip))), store, 12), /超过/)
})

test('reject wrong sizes, invalid containers, cancellation, and unsupported Chat formats', async () => {
  await assert.rejects(prepareAudio(files, store, 11), /超过/)
  await assert.rejects(prepareAudio(files, { async *readFileStream() { yield bytes.subarray(1) } }, 12), /不完整/)
  await assert.rejects(prepareAudio(files, { async *readFileStream() { yield Buffer.alloc(13) } }, 12), /长度/)
  await assert.rejects(prepareAudio(files, { async *readFileStream() { yield Buffer.alloc(12) } }, 12), /文件头/)
  await assert.rejects(prepareAudio(files, store, 12, AbortSignal.abort()), { name: 'AbortError' })
  const other = selectAudio(options(user('a', file('test.astra.ogg'))))
  await assert.rejects(prepareAudio(other, store, 12, undefined, 'openai-completions'), /Chat Completions/)
})

test('text resembling a file handle cannot forge, duplicate, or displace an audio part', async () => {
  const picked = await prepareAudio(files, store, 12)
  const llm = { fileRequestText: () => 'ref' }
  assert.throws(() => markProjected(options(user('u', text('other'))), files, picked, llm), /projection/)
  const marked = markProjected(options(user('u', text('ref'), text('ref'))), files, picked, llm)
  const token = [...marked.tokens.keys()][0]
  const input = content => ({ input: [{ role: 'user', content }] })
  assert.throws(() => withAudio(input('ref'), marked), /lost/)
  assert.throws(() => withAudio(input(token + token), marked), /duplicate/)
  const base = input(`ref${token}ref`)
  const wire = withAudio(base, marked)
  assert.deepEqual(wire.input[0].content.map(p => p.type), ['input_text', 'input_audio', 'input_text'])
  assert.equal(base.input[0].content, `ref${token}ref`)
})

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0
for (const [format, muxer, mime] of [ ['wav', 'wav', 'wav'], ['mp3', 'mp3', 'mpeg'], ['m4a', 'mp4', 'mp4'], ['webm', 'webm', 'webm'], ['ogg', 'ogg', 'ogg'] ]) {
  test(`Responses preserves real ${format} audio`, { skip: !ffmpeg && 'ffmpeg unavailable' }, async () => {
    const args = ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=520:duration=0.1']
    if (format === 'm4a') args.push('-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov')
    const sample = spawnSync('ffmpeg', [...args, '-f', muxer, 'pipe:1'], { timeout: 5000 })
    assert.equal(sample.status, 0, sample.stderr.toString())
    const list = selectAudio(options(user('1', file(`sample.astra.${format}`, sample.stdout.length))))
    const result = await prepareAudio(list, { async *readFileStream() { yield sample.stdout } }, 1024 * 1024, undefined, 'openai-responses')
    assert.deepEqual(result.get(list[0]), { type: 'input_audio', audio_url: `data:audio/${mime};base64,${sample.stdout.toString('base64')}` })
  })
}
