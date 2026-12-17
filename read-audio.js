import { randomUUID } from 'node:crypto'
import { basename, extname, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { audioEnabled, checkHeader } from './audio.js'
import { directory, workspace } from './snapshots.js'

const execute = promisify(execFile)
const demuxers = new Map(Object.entries({ wav: 'wav', mp3: 'mp3', m4a: 'mov', webm: 'matroska', ogg: 'ogg', flac: 'flac', aac: 'aac', opus: 'ogg' }))
const convertible = new Set(['flac', 'aac', 'opus'])
const maxFiles = 8

function requested(args, limit) {
  const { start_seconds, duration_seconds } = args
  // Some structured clients include all optional keys with empty values.
  const file_path = args.file_path === '' ? undefined : args.file_path
  const file_paths = Array.isArray(args.file_paths) && !args.file_paths.length ? undefined : args.file_paths
  const files = Array.isArray(args.files) && !args.files.length ? undefined : args.files
  if ([file_path, file_paths, files].filter(x => x != null).length !== 1) {
    throw new Error('Choose one of file_path, file_paths or files')
  }
  if (files != null && ((start_seconds ?? 0) !== 0 || duration_seconds != null)) throw new Error('Specify times on each files item')
  const paths = file_path != null ? [file_path] : file_paths
  const list = files ?? (Array.isArray(paths) ? paths.map(file_path => ({ file_path, start_seconds, duration_seconds })) : [])
  if (!Array.isArray(list) || !list.length || list.length > maxFiles) throw new Error(`Choose 1–${maxFiles} audio files`)
  return list.map(item => {
    const path = item?.file_path
    if (typeof path !== 'string' || !path.trim()) throw new Error('A nonempty audio file_path is required')
    const format = extname(path).slice(1).toLowerCase()
    if (!demuxers.has(format)) throw new Error('Choose WAV, MP3, M4A, WebM, Ogg, FLAC, AAC or Opus')
    const start = item.start_seconds ?? 0
    const duration = item.duration_seconds ?? undefined
    if (!Number.isFinite(start) || start < 0) throw new Error('start_seconds must be non-negative')
    if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0 || duration > limit)) {
      throw new Error(`duration_seconds must be positive and at most ${limit}`)
    }
    return { path, format, start, duration }
  })
}

// Decode only an already authorized copy. A seekable input handles MP4 files
// whose index is at the end. Force a demuxer and disallow network protocols.
async function clip(data, item, budget, signal) {
  if (budget <= 44) throw new Error('Audio budget exhausted. Request a shorter excerpt.')
  const temp = await mkdtemp(join(tmpdir(), 'astra-audio-'))
  try {
    const path = join(temp, 'source')
    await writeFile(path, data, { mode: 0o600, flag: 'wx', signal })
    const args = ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-f', demuxers.get(item.format),
      '-ss', String(item.start), '-i', path, '-map', '0:a:0']
    if (item.duration !== undefined) args.push('-t', String(item.duration))
    args.push('-vn', '-ac', '2', '-ar', '44100', '-f', 's16le', 'pipe:1')
    const { stdout } = await execute('ffmpeg', args, { signal, timeout: 45000, maxBuffer: budget - 44, encoding: 'buffer', windowsHide: true })
    if (!stdout.length) throw new Error('Empty audio excerpt. Check the start time.')
    // A streamed WAV from ffmpeg would have unknown sizes. Fill them exactly.
    const header = Buffer.alloc(44)
    header.write('RIFF'); header.writeUInt32LE(stdout.length + 36, 4); header.write('WAVEfmt ', 8)
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22)
    header.writeUInt32LE(44100, 24); header.writeUInt32LE(44100 * 4, 28)
    header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34)
    header.write('data', 36); header.writeUInt32LE(stdout.length, 40)
    return Buffer.concat([header, stdout])
  } catch (error) {
    signal?.throwIfAborted()
    if (error.code === 'ENOENT') throw new Error('Install FFmpeg for audio excerpts or conversion')
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('Audio exceeds request budget. Choose a shorter duration_seconds.')
    if (error.cmd) throw new Error('FFmpeg could not decode the recording. Check its format and time range.')
    throw error
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

const times = {
  start_seconds: { type: 'number', description: 'Offset from start, default 0.' },
  duration_seconds: { type: 'number', description: 'Positive clip length. Omit for the rest.' },
}
const pathField = { type: 'string', description: 'Audio path inside the workspace.' }
const fileSchema = {
  type: 'object', additionalProperties: false, required: ['name', 'path', 'bytes', 'format', 'start_seconds'],
  properties: { name: { type: 'string' }, path: { type: 'string' }, bytes: { type: 'integer' }, format: { type: 'string' }, ...times },
}

export function defineReadAudioTool(ctx, config = {}) {
  const maxBytes = config.maxBytes ?? 20 * 1024 * 1024
  const maxSourceBytes = config.maxSourceBytes ?? 100 * 1024 * 1024
  const maxClipSeconds = config.maxClipSeconds ?? 600
  for (const limit of [maxBytes, maxSourceBytes, maxClipSeconds]) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid read_audio limit')
  }
  return {
    name: 'read_audio',
    description: 'Listen to workspace audio in the next model step. Saves local snapshots and sends the selected audio to the model. Choose file_path, file_paths or files (up to 8). FFmpeg handles excerpts and FLAC/AAC/Opus.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        file_path: pathField, ...times,
        file_paths: { type: 'array', items: { type: 'string' }, description: 'Compare paths with the same time range.' },
        files: { type: 'array', description: 'Separate ranges per file. Set times here only.', items: {
          type: 'object', additionalProperties: false, required: ['file_path'], properties: { file_path: pathField, ...times },
        } },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, required: ['files', 'context_path'], properties: {
        context_path: { type: 'string' }, files: { type: 'array', items: fileSchema },
      } },
      render: (_, value) => [{ type: 'text', text: value.files.map((f, i) =>
        `${i + 1}. ${JSON.stringify(f.name)} from ${f.start_seconds}s${f.duration_seconds ? ` for ${f.duration_seconds}s` : ''} (${f.bytes} bytes) → ${f.path}`).join('\n') }],
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const session = exec.agent?.session
      if (!session) throw new Error('read_audio needs an active workspace')
      const selection = exec.agent.model?.current?.()
      if (!audioEnabled(selection?.model, config)) throw new Error('Audio input is not enabled for the current model')
      const { signal } = exec
      signal?.throwIfAborted()
      const items = requested(args, maxClipSeconds)
      const cache = await workspace(ctx, session, signal)
      if (!cache.writable) throw new Error('read_audio requires snapshot storage. Workspace is read-only.')
      const { provider, model } = selection
      const adapter = provider && ctx.get('llm')?.registration?.(provider)?.adapter
      const chat = adapter?.current?.().models.getModel(provider, model)?.api === 'openai-completions'
      let remaining = maxBytes
      const pending = []
      for (const item of items) {
        signal?.throwIfAborted()
        const target = await ctx.fs.resolve(item.path, { cwd: cache.cwd, signal })
        if (!ctx.fs.contains(cache.root, target)) throw new Error('Audio must be inside this workspace')
        const info = await ctx.fs.stat(target, signal)
        if (info?.type !== 'file' || !info.size || info.size > maxSourceBytes) throw new Error(`Expected a nonempty audio file up to ${maxSourceBytes} bytes`)
        const convert = item.start > 0 || item.duration !== undefined || convertible.has(item.format) || (chat && !['wav', 'mp3'].includes(item.format))
        const cap = convert ? maxSourceBytes : Math.min(maxSourceBytes, remaining)
        if (info.size > cap) throw new Error(`Audio exceeds ${maxBytes} bytes. Request a shorter excerpt.`)
        const source = Buffer.from(await ctx.fs.readBytes(target, signal, cap))
        if (source.length !== info.size) throw new Error('Audio size changed during the read. Retry when rendering is complete.')
        const bytes = convert ? await clip(source, item, remaining, signal) : source
        const format = convert ? 'wav' : item.format
        checkHeader(bytes, format)
        remaining -= bytes.length
        if (remaining < 0) throw new Error('Audio exceeds request budget')
        pending.push({ bytes, format, item })
      }
      const files = []
      const content = []
      for (const { bytes, format, item } of pending) {
        const path = await cache.save(bytes, format)
        const name = basename(item.path)
        const label = Array.from(name).slice(0, 48).join('')
        const attachment = await ctx.attachments.saveFile({ data: bytes, name: `${label}.astra.${format}` })
        content.push({ type: 'file', attachment })
        files.push({ path, name, format, bytes: bytes.length, start_seconds: item.start,
          ...(item.duration === undefined ? {} : { duration_seconds: item.duration }) })
      }
      signal?.throwIfAborted()
      exec.deferContext({ role: 'user', id: randomUUID(), source: { kind: 'astra-audio', callId: exec.callId }, content })
      return { files, context_path: directory }
    },
    presentCall(args) {
      return { card: 'generic', kind: 'read', title: `Read audio ${args.file_path ?? `(${args.files?.length ?? args.file_paths?.length ?? 0})`}` }
    },
  }
}

export function registerReadAudioTool(ctx, config) {
  const tool = defineReadAudioTool(ctx, config)
  // 0.3 queries the registry for each agent and checks the same definition
  // again before dispatch. Older hosts activate tools through register.when.
  if (typeof ctx.tools.include === 'function') {
    const enabled = agent => audioEnabled(agent?.model?.current?.()?.model, config)
    return ctx.tools.include({
      get: (name, agent) => name === tool.name && enabled(agent) ? tool : undefined,
      getAll: agent => enabled(agent) ? [tool] : [],
    })
  }
  return ctx.tools.register(tool, { when: ({ modelSelection }) => audioEnabled(modelSelection.model, config) })
}
