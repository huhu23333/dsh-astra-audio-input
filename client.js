window.__ModuleLoader__.load({
  id: 'dsh-astra-audio-input',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ns = 'astraAudioInput'
    const labels = {
      zh: {
        choose: '添加 Astra 原生音频（WAV、MP3，Responses 还支持 M4A、WebM、Ogg）',
        invalid: '请选择非空 WAV、MP3、M4A、WebM 或 Ogg 音频。',
        busy: '暂时无法添加音频，请重试。',
        ready: '发送后，Astra 会收到标记的音频原文件。',
        switched: '当前模型不接收 Astra 原生音频。',
      },
      en: {
        choose: 'Attach Astra audio (WAV, MP3, plus M4A, WebM and Ogg on Responses)',
        invalid: 'Choose nonempty WAV, MP3, M4A, WebM or Ogg audio.',
        busy: 'Could not attach audio. Try again.',
        ready: 'Sending shares the marked audio files with Astra.',
        switched: 'The selected model will not receive native Astra audio.',
      },
    }
    const audio = /\.astra\.(wav|mp3|m4a|webm|ogg)$/i
    const css = `
      .astra-audio-pick{display:inline-grid;place-items:center;width:30px;height:30px;border:0;border-radius:9px;padding:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
      .astra-audio-pick:is(:hover,:focus-visible){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary)}
      .astra-audio-pick:disabled{cursor:default;opacity:.5}
      .astra-audio-note{font-size:12px;line-height:18px;padding:3px 8px;color:var(--dsw-alias-label-secondary)}
      .astra-audio-note[role=alert]{color:var(--dsw-alias-state-error-primary)}`

    function useAstra(directory) {
      return React.useSyncExternalStore(fn => directory.subscribe(fn),
        () => directory.getSnapshot().current?.model === 'gpt-6.3-astra')
    }

    function Picker({ sessionId, inputActions, useInput, directory, conversation, t }) {
      const picker = React.useRef(null)
      const [error, setError] = React.useState(null)
      const locked = useInput(state => state.phase !== 'plain')
      const enabled = useAstra(directory)
      React.useEffect(() => { setError(null) }, [sessionId, enabled])
      if (!enabled) return null
      function pick(event) {
        const files = Array.from(event.currentTarget.files || [])
        event.currentTarget.value = ''
        if (!files.length) return
        if (files.some(file => !file.size || !/\.(wav|mp3|m4a|webm|ogg)$/i.test(file.name))) {
          setError('invalid')
          return
        }
        const marked = files.map(file => new File([file],
          audio.test(file.name) ? file.name : file.name.replace(/\.(wav|mp3|m4a|webm|ogg)$/i, '.astra.$1'),
          { type: file.type.startsWith('audio/') ? file.type : 'application/octet-stream', lastModified: file.lastModified }))
        let drafts
        try {
          drafts = conversation.createDrafts(sessionId, marked, true)
          if (!inputActions.addAttachments(drafts.map(draft => draft.id))) throw new Error('Busy')
          setError(null)
        } catch {
          if (drafts) conversation.releaseDraftAttachments(drafts)
          setError('busy')
        }
      }
      return h(React.Fragment, null,
        h('style', null, css),
        h('input', { type: 'file', key: sessionId, ref: picker, hidden: true, multiple: true, accept: '.wav,.mp3,.m4a,.webm,.ogg', onChange: pick }),
        h('button', { type: 'button', className: 'astra-audio-pick', disabled: locked,
          'aria-label': t('choose'), title: t('choose'), onClick: () => { setError(null); picker.current.click() } },
        h('svg', { viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor',
          strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true },
        h('path', { d: 'M3 10v4m4-8v12m5-15v18m5-13v8m4-6v4' }))),
        error && h('span', { className: 'astra-audio-note', role: 'alert' }, t(error)))
    }

    function Note({ directory, conversation, useInput, t }) {
      const enabled = useAstra(directory)
      const ids = useInput(state => state.attachmentIds)
      if (!ids.length || !conversation.resolveDraftAttachments(ids).some(d => audio.test(d.file?.name))) return null
      return h('div', { className: 'astra-audio-note', role: enabled ? 'status' : 'alert' },
        h('style', null, css), t(enabled ? 'ready' : 'switched'))
    }
    return {
      inject: ['slots', 'locale', 'modelDirectories', 'conversation'],
      apply(ctx) {
        for (const [lang, dict] of Object.entries(labels)) ctx.effect(() => ctx.locale.register(ns, lang, dict))
        const conversation = ctx.get('conversation')
        for (const [name, component] of [['conversation.input.left', Picker], ['conversation.composer.dock', Note]]) {
          ctx.slots.inject(name, () => ctx.slots.register({
            name, id: 'astra-audio-input', order: 15, locale: ns,
            inject: sessionId => ({ directory: ctx.modelDirectories.directoryFor(sessionId).store, conversation }),
          }, component))
        }
      },
    }
  },
})
