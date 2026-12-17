import { randomUUID } from 'node:crypto'

export const modelId = 'gpt-6.3-astra'
const mime = { wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', webm: 'audio/webm', ogg: 'audio/ogg' }
const extension = /\.astra\.(wav|mp3|m4a|webm|ogg)$/i

// DSH wraps live settings in a volatile reference. Read it at each decision.
export function audioEnabled(model, config = {}) {
  const { enabledModels = [modelId] } = config
  const ids = Array.isArray(enabledModels) ? enabledModels : enabledModels?.get?.()
  return typeof model === 'string' && model.length > 0 && Array.isArray(ids) && ids.includes(model)
}

// The marker is part of the upload name, so replay never depends on a browser cache.
export function selectAudio(options, config) {
  if (!audioEnabled(options.model, config) || options.purpose) return []
  const files = []
  let latest
  for (const message of options.messages) {
    const fromTool = message.source?.kind === 'astra-audio' && typeof message.source.callId === 'string' && message.source.callId.length > 0
    if (message.role !== 'user' || (!fromTool && message.source?.kind !== 'user') || !message.id) continue
    latest = message.id
    for (const [index, block] of message.content.entries()) {
      if (block.type !== 'file') continue
      const match = extension.exec(block.attachment.name)
      if (match) files.push({ id: message.id, index, ref: block.attachment, format: match[1].toLowerCase() })
    }
  }
  return files.map(file => ({ ...file, current: file.id === latest }))
}

export function checkHeader(bytes, format) {
  const tag = (start, end) => bytes.toString('latin1', start, end)
  const valid = {
    wav: bytes.length >= 44 && tag(0, 4) === 'RIFF' && tag(8, 12) === 'WAVE',
    mp3: bytes.length >= 10 && (tag(0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2)),
    m4a: bytes.length >= 16 && tag(4, 8) === 'ftyp',
    webm: bytes.length >= 12 && bytes.readUInt32BE(0) === 0x1a45dfa3 && tag(0, 4096).includes('webm'),
    ogg: bytes.length >= 27 && tag(0, 4) === 'OggS',
  }[format]
  if (!valid) throw new Error(`Astra 音频文件头与 ${format.toUpperCase()} 不匹配，请检查或转换格式。`)
}

async function readAudio(store, { ref, format }, signal) {
  const bytes = Buffer.alloc(ref.bytes)
  let offset = 0
  for await (const chunk of store.readFileStream(ref, signal)) {
    signal?.throwIfAborted()
    if (offset + chunk.byteLength > bytes.length) throw new Error('Astra 音频长度不符。')
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  if (offset !== bytes.length) throw new Error('Astra 音频附件不完整。')
  checkHeader(bytes, format)
  return bytes
}

async function encodedAudio(store, file, signal, cache) {
  if (cache) {
    try {
      const copy = await cache.read(file.ref, file.format)
      checkHeader(copy, file.format)
      return copy.toString('base64')
    } catch { signal?.throwIfAborted() }
  }
  const bytes = await readAudio(store, file, signal)
  // Uploads also get a workspace mirror. An unavailable or read-only cache
  // must not prevent use of the original verified DSH attachment.
  if (cache?.writable) {
    try { await cache.save(bytes, file.format) }
    catch { signal?.throwIfAborted() }
  }
  return bytes.toString('base64')
}

// Reserve space for the newest turn first. A bad historical attachment must not
// lock the session after the user corrects a rejected upload.
export async function prepareAudio(files, store, maxBytes, signal, api, cache) {
  const chat = api === 'openai-completions'
  const selected = new Map()
  let left = maxBytes
  for (const file of files.slice().reverse()) {
    signal?.throwIfAborted()
    const { ref } = file
    try {
      if (!Number.isSafeInteger(ref.bytes) || ref.bytes <= 0 || ref.bytes > left) {
        throw new Error(`音频为空或单次请求超过 ${maxBytes} 字节，请缩短音频或改用 MP3。`)
      }
      const { format } = file
      if (chat && format !== 'wav' && format !== 'mp3') {
        throw new Error('Chat Completions 仅支持 WAV、MP3。其他格式请切换到 Responses。')
      }
      const data = await encodedAudio(store, file, signal, cache)
      left -= ref.bytes
      selected.set(file, chat
        ? { type: 'input_audio', input_audio: { format, data } }
        : { type: 'input_audio', audio_url: `data:${mime[format]};base64,${data}` })
    } catch (error) {
      signal?.throwIfAborted()
      if (file.current) throw error
    }
  }
  return selected
}

// DSH has projected files to text by now. Identify an occurrence by the durable
// message id AND block position, never by parsing paths in user-provided text.
export function markProjected(options, files, selected, llm) {
  const byId = new Map()
  const tokens = new Map()
  const prefix = `__astra_${randomUUID()}_`
  for (const file of files) {
    if (!byId.has(file.id)) byId.set(file.id, [])
    byId.get(file.id).push(file)
  }
  let count = 0
  const messages = options.messages.map(message => {
    const matches = message.role === 'user' && byId.get(message.id)
    if (!matches) return message
    const content = message.content.slice()
    for (const file of matches) {
      const block = content[file.index]
      if (block?.type !== 'text' || block.text !== llm.fileRequestText(file.ref)) {
        throw new Error('Astra audio: DSH attachment projection changed.')
      }
      const label = JSON.stringify(file.ref.name)
      const part = selected.get(file)
      const token = `${prefix}${count++}__`
      if (part) tokens.set(token, part)
      const text = part ? `[Audio ${label}]${token}` : `[Earlier audio ${label} omitted]`
      content[file.index] = { type: 'text', text }
    }
    return { ...message, content }
  })
  if (count !== files.length) throw new Error('Astra audio: missing or duplicated user message.')
  return { request: { ...options, messages }, tokens, prefix }
}

// pi-ai can concatenate adjacent text or emit separate text and image parts.
// Replace each per-call token exactly once, retaining the position of every part.
export function withAudio(payload, { tokens, prefix }) {
  const responses = Array.isArray(payload?.input)
  const key = responses ? 'input' : 'messages'
  const textType = responses ? 'input_text' : 'text'
  if (!Array.isArray(payload?.[key])) throw new Error('Astra audio: unsupported OpenAI request.')
  const remaining = new Map(tokens)
  const pattern = new RegExp(`(${prefix}\\d+__)`, 'g')
  const messages = payload[key].map(message => {
    if (message.role !== 'user') return message
    const parts = typeof message.content === 'string'
      ? [{ type: textType, text: message.content }] : message.content
    if (!Array.isArray(parts)) return message
    let changed = false
    const content = parts.flatMap(part => {
      if (part.type !== textType || !part.text.includes(prefix)) return [part]
      changed = true
      return part.text.split(pattern).filter(Boolean).map(piece => {
        if (!tokens.has(piece)) return { ...part, text: piece }
        if (!remaining.delete(piece)) throw new Error('Astra audio: duplicate audio placeholder.')
        return tokens.get(piece)
      })
    })
    return changed ? { ...message, content } : message
  })
  if (remaining.size) throw new Error('Astra audio: request serialization lost an audio placeholder.')
  return { ...payload, [key]: messages }
}
