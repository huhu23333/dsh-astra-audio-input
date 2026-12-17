import z from '@deepseek-ai/schemastery'
import { AsyncLocalStorage } from 'node:async_hooks'
import { registerReadAudioTool } from './read-audio.js'
import { requestCache } from './snapshots.js'
import { modelId, markProjected, prepareAudio, selectAudio, withAudio } from './audio.js'

export const inject = ['llm', 'attachments']
export const Config = z.object({
  enabledModels: z.array(z.string().min(1).required()).default([modelId]).volatile(),
  maxBytes: z.number().min(1).default(20 * 1024 * 1024),
  maxSourceBytes: z.number().min(1).default(100 * 1024 * 1024),
  maxClipSeconds: z.number().min(1).default(600),
})
const supported = new Set(['openai-responses', 'openai-completions', 'openai-codex-responses', 'azure-openai-responses'])

// Keep the adapter's prepared model, authentication, image conversion, stream
// parser and abort handling. Only this invocation sees a decorated pi-ai model
// collection. The shared collection and global HTTP functions stay untouched.
async function* dispatch(original, adapter, options, snapshot, call) {
  const { models } = snapshot
  const model = models.getModel(options.provider, options.model)
  if (!supported.has(model?.api)) throw new Error('原生音频需要 OpenAI Responses 或 Chat Completions 协议。')
  const cache = await requestCache(call.ctx, options)
  const selected = await prepareAudio(call.files, call.store, call.maxBytes, options.signal, model.api, cache)
  const marked = markProjected(options, call.files, selected, call.llm)
  const local = Object.create(models)
  local.streamSimple = (model, context, controls) => models.streamSimple(model, context, {
    ...controls,
    async onPayload(payload, target) {
      const base = await controls.onPayload?.(payload, target) ?? payload
      return withAudio(base, marked)
    },
  })
  yield* original.call(adapter, marked.request, { ...snapshot, models: local })
}

async function* failure(message) {
  yield { type: 'finish', reason: { kind: 'error', failure: { code: 'ASTRA_AUDIO_UNSUPPORTED', message } } }
}

export function apply(ctx, config = {}) {
  const maxBytes = config.maxBytes ?? 20 * 1024 * 1024
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Astra audio: invalid maxBytes')
  ctx.inject(['tools', 'fs', 'sandboxPolicy'], scope => {
    registerReadAudioTool(scope, config)
  })
  const scope = new AsyncLocalStorage()
  const bridges = new Map()
  const llm = ctx.llm

  // DSH 0.2.1-rc.3 does not expose a provider payload event. Bridge the one
  // pi-ai instance on demand. Unrelated streams always call the original method.
  function attach(adapter) {
    if (bridges.has(adapter)) return adapter.streamWithSnapshot === bridges.get(adapter).wrapper
    const original = adapter?.streamWithSnapshot
    if (typeof original !== 'function' || !Object.isExtensible(adapter)) return false
    const descriptor = Object.getOwnPropertyDescriptor(adapter, 'streamWithSnapshot')
    if (descriptor && !descriptor.configurable) return false
    function wrapper(options, snapshot) {
      const call = scope.getStore()
      if (!call || call.adapter !== this || call.options.model !== options.model ||
          call.options.provider !== options.provider || call.options.sessionId !== options.sessionId ||
          call.options.signal !== options.signal || options.purpose) {
        return original.call(this, options, snapshot)
      }
      return dispatch(original, this, options, snapshot, call)
    }
    Object.defineProperty(adapter, 'streamWithSnapshot', { value: wrapper, writable: true, configurable: true })
    bridges.set(adapter, { wrapper, descriptor })
    return true
  }

  ctx.effect(() => () => {
    for (const [adapter, { wrapper, descriptor }] of bridges) {
      if (adapter.streamWithSnapshot !== wrapper) continue
      if (descriptor) Object.defineProperty(adapter, 'streamWithSnapshot', descriptor)
      else delete adapter.streamWithSnapshot
    }
    bridges.clear()
    scope.disable()
  })

  ctx.on('llm/stream', (options, next) => {
    const files = selectAudio(options, config)
    if (!files.length) return next()
    const adapter = llm.registration?.(options.provider)?.adapter
    if (!attach(adapter)) return failure('当前 DSH 适配器不支持原生音频，请检查 pi-ai 版本。')
    const call = { ctx, options, adapter, files, maxBytes, llm, store: ctx.attachments }
    const stream = scope.run(call, next)
    // A lazy stream starts work on next(), after the waterfall has returned.
    return {
      [Symbol.asyncIterator]() {
        const iterator = scope.run(call, () => stream[Symbol.asyncIterator]())
        return {
          next: () => scope.run(call, () => iterator.next()),
          return: async () => scope.run(call, () => iterator.return?.() ?? { done: true }),
        }
      },
    }
  })
}
