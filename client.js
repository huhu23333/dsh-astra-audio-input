window.__ModuleLoader__.load({
  id: 'dsh-astra-audio-input',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ns = 'astraAudioInput'
    const labels = {
      zh: {
        choose: '添加原生音频（WAV、MP3，Responses 还支持 M4A、WebM、Ogg）',
        invalid: '请选择非空 WAV、MP3、M4A、WebM 或 Ogg 音频。',
        busy: '暂时无法添加音频，请重试。',
        ready: '发送后，当前模型会收到标记的音频原文件。',
        switched: '当前模型未启用原生音频输入。',
        models: '启用音频输入的模型',
        hint: '仅选择支持原生音频的模型。按完整模型 ID 匹配，同名模型在所有提供商下同时启用。修改后自动保存。',
        search: '搜索模型或输入完整模型 ID', add: '添加', remove: '移除', clear: '全部关闭', reset: '恢复默认',
        off: '未启用任何模型，音频上传按钮和 read_audio 均已关闭。',
        loading: '正在加载模型设置…', unavailable: '当前无法读取模型设置。', readonly: '当前设置为只读。',
        failed: '保存失败，请检查设置后重试。', saving: '正在保存…', saved: '已保存',
        noCatalog: '无法加载模型目录，仍可手动添加模型 ID。',
      },
      en: {
        choose: 'Attach native audio (WAV, MP3, plus M4A, WebM and Ogg on Responses)',
        invalid: 'Choose nonempty WAV, MP3, M4A, WebM or Ogg audio.',
        busy: 'Could not attach audio. Try again.',
        ready: 'Sending shares the marked audio files with the current model.',
        switched: 'Native audio input is off for this model.',
        models: 'Models with audio input',
        hint: 'Choose models that accept native audio. Exact model IDs apply across all providers. Changes save automatically.',
        search: 'Search models or enter an exact model ID', add: 'Add', remove: 'Remove', clear: 'Disable all', reset: 'Restore default',
        off: 'No models enabled. The audio picker and read_audio are off.',
        loading: 'Loading model settings…', unavailable: 'Model settings are unavailable.', readonly: 'These settings are read-only.',
        failed: 'Could not save. Check the settings and try again.', saving: 'Saving…', saved: 'Saved',
        noCatalog: 'Could not load the model catalog. You can still enter a model ID.',
      },
    }
    const audio = /\.astra\.(wav|mp3|m4a|webm|ogg)$/i
    const css = `
      .astra-audio-pick{display:inline-grid;place-items:center;width:30px;height:30px;border:0;border-radius:9px;padding:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
      .astra-audio-pick:is(:hover,:focus-visible){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary)}
      .astra-audio-pick:disabled{cursor:default;opacity:.5}
      .astra-audio-note{font-size:12px;line-height:18px;padding:3px 8px;color:var(--dsw-alias-label-secondary)}
      .astra-audio-note[role=alert]{color:var(--dsw-alias-state-error-primary)}`

    const settingsStyle = `
      .astra-models{display:grid;gap:12px;min-width:0;font-size:14px;line-height:1.5}
      .astra-models p,.astra-models h3{margin:0}
      .astra-models h3{font-size:16px;font-weight:600}
      .astra-models p,.astra-models small{color:var(--dsw-alias-label-secondary);font-size:13px}
      .astra-models .row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .astra-models button,.astra-models input[type=search]{font:inherit;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:8px;padding:6px 12px}
      .astra-models button{cursor:pointer}
      .astra-models button:disabled{opacity:.5;cursor:default}
      .astra-models button:hover:not(:disabled),.astra-models label:hover{background:var(--dsw-alias-bg-layer-2)}
      .astra-models button.chip{display:flex;align-items:center;gap:8px;border-radius:16px;padding:4px 10px;overflow-wrap:anywhere;max-width:100%;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent)}
      .astra-models input[type=search]{flex:1;min-width:140px}
      .astra-models .choices{max-height:220px;overflow:auto}
      .astra-models label{display:flex;align-items:center;gap:10px;padding:7px 8px;cursor:pointer;border-radius:6px;overflow-wrap:anywhere}
      .astra-models input[type=checkbox]{accent-color:var(--dsw-alias-brand-primary)}
      .astra-models small{margin-inline-start:auto;text-align:end}
      .astra-models [role=alert]{color:var(--dsw-alias-state-error-primary)}`

    function Models({ settings, loadCatalog, t }) {
      const { status, value, revision, writable } = useStore(settings)
      const [query, setQuery] = React.useState('')
      const [catalog, setCatalog] = React.useState([])
      const [notice, setNotice] = React.useState('')
      React.useEffect(() => {
        let active = true
        loadCatalog().then(rows => { if (active) setCatalog(rows) }, () => { if (active) setCatalog(null) })
        return () => { active = false }
      }, [loadCatalog])
      if (status !== 'ready') return h('p', null, t(status === 'loading' ? 'loading' : 'unavailable'))
      const ids = [...new Set(value.enabledModels)]
      const disabled = !writable || notice === 'saving'
      const id = query.trim()
      const rows = (catalog ?? []).filter(([model, providers]) =>
        (model + ' ' + providers).toLowerCase().includes(id.toLowerCase()))
      async function save(next) {
        if (disabled) return
        setNotice('saving')
        try {
          const op = next === undefined ? { op: 'unset' } : { op: 'set', value: next }
          const ok = await settings.mutate([{ ...op, path: ['enabledModels'] }], revision)
          setNotice(ok ? 'saved' : 'failed')
          if (ok) setQuery('')
        } catch { setNotice('failed') }
      }
      const toggle = model => save(ids.includes(model) ? ids.filter(x => x !== model) : [...ids, model])
      const canAdd = !!id && !disabled && !ids.includes(id)
      return h('section', { className: 'astra-models' },
        h('style', null, settingsStyle), h('h3', null, t('models')), h('p', null, t('hint')),
        ids.length ? h('div', { className: 'row' }, ids.map(model => h('button', {
          type: 'button', key: model, className: 'chip', disabled, 'aria-label': t('remove') + ' ' + model,
          onClick: () => toggle(model),
        }, model, h('span', { 'aria-hidden': true }, '×')))) : h('p', null, t('off')),
        h('div', { className: 'row' }, h('input', { type: 'search', value: query, disabled,
          'aria-label': t('search'), placeholder: t('search'), onChange: e => setQuery(e.target.value),
          onKeyDown: e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (canAdd) toggle(id) }
          },
        }), h('button', { type: 'button', disabled: !canAdd, onClick: () => toggle(id) }, t('add'))),
        catalog === null && h('p', null, t('noCatalog')),
        rows.length > 0 && h('div', { className: 'choices' }, rows.map(([model, providers]) =>
          h('label', { key: model }, h('input', { type: 'checkbox', checked: ids.includes(model), disabled,
            onChange: () => toggle(model) }), model, h('small', null, providers)))),
        h('div', { className: 'row' },
          h('button', { type: 'button', disabled: disabled || !ids.length, onClick: () => save([]) }, t('clear')),
          h('button', { type: 'button', disabled, onClick: () => save(undefined) }, t('reset')),
          h('small', { role: notice === 'failed' ? 'alert' : 'status' }, !writable ? t('readonly') : notice && t(notice))))
    }

    function useStore(store) {
      return React.useSyncExternalStore(fn => store.subscribe(fn), () => store.getSnapshot())
    }

    function useEnabled(directory, settings) {
      const current = useStore(directory).current
      const snapshot = useStore(settings)
      const ids = snapshot.value?.enabledModels
      return snapshot.status === 'ready' && !!current && Array.isArray(ids) && ids.includes(current.model)
    }

    function Picker({ sessionId, inputActions, useInput, directory, settings, conversation, t }) {
      const picker = React.useRef(null)
      const [error, setError] = React.useState(null)
      const locked = useInput(state => state.phase !== 'plain')
      const enabled = useEnabled(directory, settings)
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

    function Note({ directory, settings, conversation, useInput, t }) {
      const enabled = useEnabled(directory, settings)
      const ids = useInput(state => state.attachmentIds)
      if (!ids.length || !conversation.resolveDraftAttachments(ids).some(d => audio.test(d.file?.name))) return null
      return h('div', { className: 'astra-audio-note', role: enabled ? 'status' : 'alert' },
        h('style', null, css), t(enabled ? 'ready' : 'switched'))
    }
    return {
      inject: ['slots', 'locale', 'modelDirectories', 'conversation', 'configForms', 'remote', 'remote.session'],
      apply(ctx) {
        for (const [lang, dict] of Object.entries(labels)) ctx.effect(() => ctx.locale.register(ns, lang, dict))
        const conversation = ctx.get('conversation')
        const settings = ctx.configForms.get('astra-audio-input')
        // The catalog moved from remote.session to remote.models in 0.3.
        let models
        ctx.inject(['remote.models'], scope => {
          models = scope.remote.models
          return () => { models = undefined }
        })
        async function loadCatalog() {
          const result = await (models ? models.catalog() : ctx.remote.session.modelCatalog())
          if (!result.ok) throw new Error('Model catalog unavailable')
          const rows = new Map()
          for (const group of result.value.groups) {
            for (const { id } of group.models) {
              if (!rows.has(id)) rows.set(id, [])
              rows.get(id).push(group.provider?.name ?? group.id)
            }
          }
          return [...rows].map(([id, providers]) => [id, providers.join(', ')])
        }
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config', key: 'dsh-astra-audio-input', locale: ns,
          inject: () => ({ settings, loadCatalog }),
        }, Models))
        for (const [name, component] of [['conversation.input.left', Picker], ['conversation.input.dock', Note]]) {
          ctx.slots.inject(name, () => ctx.slots.register({
            name, id: 'astra-audio-input', order: 15, locale: ns,
            inject: sessionId => ({ directory: ctx.modelDirectories.directoryFor(sessionId).store, settings, conversation }),
          }, component))
        }
      },
    }
  },
})
