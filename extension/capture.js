;(() => {
  if (globalThis.__myLexiconCapture) return
  const panel = location.protocol === 'chrome-extension:'
  let current
  const id = () =>
    crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
  function selection(fallback) {
    const selected = window.getSelection()
    if (document.activeElement?.matches('input[type=password]'))
      return { input: { text: '', context: '', title: '', url: '' } }
    const text = (fallback || selected?.toString() || '').trim()
    let rect,
      context = ''
    if (text && selected?.rangeCount && selected.toString().trim() === text) {
      const range = selected.getRangeAt(0)
      rect = range.getBoundingClientRect()
      const node = range.startContainer
      const start = node.nodeType === 1 ? node : node.parentElement
      const block = start?.closest('p,li,blockquote,h1,h2,h3,h4,h5,h6,td,figcaption') || start
      if (
        block &&
        !block.isContentEditable &&
        !block.closest('input,textarea') &&
        block.contains(range.endContainer)
      ) {
        // Ignore hidden text and script contents. If rendered offsets differ, omit context.
        const passage = block.innerText || ''
        const before = document.createRange()
        before.selectNodeContents(block)
        before.setEnd(node, range.startOffset)
        const offset = before.toString().length + selected.toString().indexOf(text)
        if (passage.slice(offset, offset + text.length) === text) {
          const sentence = new Intl.Segmenter('en', { granularity: 'sentence' })
            .segment(passage)
            .containing(offset)
          if (sentence && sentence.segment.includes(text) && sentence.segment.length <= 1200)
            context = sentence.segment.trim()
          else if (text.length <= 1200)
            context = passage.slice(Math.max(0, offset - 180), offset + text.length + 180).trim()
        }
      }
    }
    const url = new URL(location.href)
    url.username = url.password = ''
    url.hash = url.search = ''
    return {
      input: {
        text,
        context,
        title: document.title.slice(0, 500),
        url: url.href.length <= 2000 ? url.href : '',
      },
      rect,
    }
  }
  async function send(request) {
    const response = await chrome.runtime.sendMessage({ action: 'capture-request', request })
    if (!response?.ok) throw new Error(response?.error || '连接已中断，请打开 MyLexicon。')
    return response.result
  }
  function close() {
    if (!current) return
    const old = current
    current = undefined
    const restore = document.activeElement === old.host
    old.events.abort()
    old.observer?.disconnect()
    old.stop?.()
    old.host.remove()
    clearTimeout(old.timer)
    clearTimeout(old.undoTimer)
    if (old.requestId) void send({ action: 'cancel', requestId: old.requestId }).catch(() => {})
    if (old.token && !old.writing)
      void send({ action: 'discard', token: old.token }).catch(() => {})
    if (restore && old.focus?.isConnected) old.focus.focus({ preventScroll: true })
  }
  function show(input, quick = false, rect) {
    display(input, quick ? 'quick' : 'explain', rect)
  }
  function translate(text) {
    display({ text }, 'translate')
  }
  function display(input, mode, rect) {
    let quick = mode === 'quick'
    close()
    const host = document.createElement('div')
    if (!panel)
      host.style.cssText =
        'all:initial!important;position:fixed!important;z-index:2147483647!important;display:block!important;'
    const root = host.attachShadow({ mode: 'closed' })
    const events = new AbortController()
    const state = { host, events, focus: document.activeElement }
    current = state
    root.innerHTML =
      '<style>' +
      styles +
      '</style><section role="region" aria-label="MyLexicon 阅读助手" lang="zh-Hans"><header><b>MyLexicon</b><span class="meta"></span><button class="close" aria-label="关闭">×</button></header><h2></h2><div class="sound"></div><p class="meaning" lang="zh-Hans"></p><p class="hint" role="status"></p><details hidden><summary>展开解释</summary><div class="more"></div></details><footer></footer></section>'
    const $ = (s) => root.querySelector(s)
    const card = $('section')
    const hint = $('.hint')
    const actions = $('footer')
    const heading = $('h2')
    const meaning = $('.meaning')
    const details = $('details')
    const more = $('.more')
    const alive = () => current === state
    function button(label, run, primary = false, parent = actions) {
      const b = document.createElement('button')
      b.textContent = label
      if (primary) b.className = 'primary'
      b.onclick = (e) => {
        if (e.isTrusted && alive()) void run(b)
      }
      parent.append(b)
      return b
    }
    function note(label, text) {
      if (!text?.trim()) return
      const row = document.createElement('p')
      const name = document.createElement('strong')
      name.textContent = label
      row.append(name, document.createTextNode(text))
      more.append(row)
    }
    function open(entryId) {
      return chrome.runtime.sendMessage({ action: 'open-service', entryId }).catch(() => {
        hint.textContent = '请重新加载扩展。'
      })
    }
    function fail(error) {
      hint.textContent = error.message || '连接失败，请重试。'
      hint.classList.add('error')
    }
    function expire() {
      if (!panel)
        state.timer = setTimeout(() => {
          if (alive()) close()
        }, 7500)
    }
    function position() {
      const { width, height } = card.getBoundingClientRect()
      const bound = (a, max) => Math.max(10, Math.min(a, max - 10))
      let x = innerWidth - width - 16,
        y = 16
      if (rect && !quick) {
        x = rect.left
        y = rect.bottom + 10
        if (y + height > innerHeight - 10) {
          if (rect.top > height + 20) y = rect.top - height - 10
          else if (rect.right + width + 20 < innerWidth) x = rect.right + 10
          else if (rect.left > width + 20) x = rect.left - width - 10
        }
      }
      host.style.setProperty('left', bound(x, innerWidth - width) + 'px', 'important')
      host.style.setProperty('top', bound(y, innerHeight - height) + 'px', 'important')
    }
    if (panel) {
      card.classList.add('panel')
      document.querySelector('#reader').append(host)
    } else {
      document.documentElement.append(host)
      state.observer = new ResizeObserver(position)
      state.observer.observe(card)
      window.addEventListener('resize', position, { signal: events.signal })
      document.addEventListener(
        'pointerdown',
        (e) => {
          if (!e.composedPath().includes(host)) close()
        },
        { capture: true, signal: events.signal },
      )
    }
    $('.close').onclick = close
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close()
        }
      },
      { capture: true, signal: events.signal },
    )
    window.addEventListener('pagehide', close, { once: true, signal: events.signal })
    function pronounce(text, accent, b) {
      const playing = state.stop
      playing?.()
      if (state.speaker === b && playing) return
      const synth = window.speechSynthesis
      const unavailable = '设备没有对应的本地语音，请检查系统语音设置。'
      const failed = '无法播放语音。'
      if (!synth || !window.SpeechSynthesisUtterance) {
        hint.textContent = unavailable
        return
      }
      let speaking = false
      let timer
      function finish(error) {
        if (state.stop !== stop) return
        state.stop = null
        clearTimeout(timer)
        synth.removeEventListener('voiceschanged', play)
        b.classList.remove('playing')
        if (error) hint.textContent = error
      }
      function stop() {
        finish()
        if (speaking) synth.cancel()
      }
      function play() {
        if (state.stop !== stop || speaking) return
        try {
          const voices = synth
            .getVoices()
            .filter(
              (v) =>
                v.localService &&
                (v.lang.replaceAll('_', '-').toLowerCase() + '-').startsWith(
                  accent.toLowerCase() + '-',
                ),
            )
          // Match the app's Automatic choice if the selected voice is no longer installed.
          const selected = state.voices?.[accent]
          const voice =
            (selected && voices.find((v) => v.voiceURI === selected)) ||
            (accent === 'en-US' &&
              (voices.find((v) => /\b(premium|enhanced|natural|neural)\b/i.test(v.name)) ??
                voices.find((v) => /\b(samantha|ava|allison|alex|zira)\b/i.test(v.name)))) ||
            voices.find((v) => v.default) ||
            voices[0]
          if (!voice) return
          if (synth.speaking || synth.pending) return finish('请等待当前朗读结束。')
          const utterance = new SpeechSynthesisUtterance(text)
          utterance.voice = voice
          utterance.lang = voice.lang.replaceAll('_', '-')
          utterance.onend = () => finish()
          utterance.onerror = () => finish(failed)
          clearTimeout(timer)
          speaking = true
          timer = setTimeout(() => {
            if (state.stop !== stop) return
            finish(failed)
            synth.cancel()
          }, 15000)
          synth.speak(utterance)
        } catch {
          finish(failed)
        }
      }
      state.stop = stop
      state.speaker = b
      b.classList.add('playing')
      // Refresh choices for an already-open reader. A sleeping or closed service
      // tab must not prevent playback with the last choices from this lookup.
      let waiting = true
      function ready(voices) {
        if (!waiting || state.stop !== stop) return
        waiting = false
        clearTimeout(timer)
        if (voices) state.voices = voices
        timer = setTimeout(() => finish(unavailable), 2500)
        synth.addEventListener('voiceschanged', play)
        play()
      }
      if (!state.voices || !state.token) return ready()
      timer = setTimeout(ready, 350)
      send({ action: 'voices', token: state.token }).then(ready, () => ready())
    }
    function render(result) {
      state.voices = result.voices
      const d = result.data
      const sentence = d.kind === 'sentence'
      const translation = /\p{Script=Han}/u.test(input.text)
      heading.textContent = d.text
      heading.lang = 'en'
      heading.classList.toggle('sentence', sentence)
      meaning.textContent = d.meaningZh
      if (sentence && !translation) heading.before(meaning)
      $('.meta').textContent = [
        { word: '单词', phrase: '短语', sentence: '句子' }[d.kind],
        d.partOfSpeech,
        d.domain,
      ]
        .filter(Boolean)
        .join(' · ')
      if (!sentence) {
        for (const [label, accent, ipa] of [
          ['UK', 'en-GB', d.pronunciationUk],
          ['US', 'en-US', d.pronunciationUs],
        ]) {
          const b = button(
            label + '  ' + (ipa || '') + '  ▸',
            (el) => pronounce(d.text, accent, el),
            false,
            $('.sound'),
          )
          b.setAttribute('aria-label', '朗读 ' + label + ' ' + (ipa || ''))
        }
        if (!d.pronunciationUs && !d.pronunciationUk) note('音标', d.pronunciation)
      }
      if (d.kind === 'word' && d.wordForms?.length) {
        const labels = {
          base: '原形',
          pastTense: '过去式',
          pastParticiple: '过去分词',
          thirdPersonSingular: '三单',
          presentParticiple: '现在分词',
          plural: '复数',
          comparative: '比较级',
          superlative: '最高级',
        }
        note(
          '词形变化',
          d.wordForms.map(({ kind, value }) => labels[kind] + ' ' + value).join(' · '),
        )
      }
      note('用法', d.usage)
      note('英文释义', d.definitionEn)
      note('语气', [d.register, d.toneNotes].filter(Boolean).join(' · '))
      note('提示', d.notes)
      for (const example of d.examples ?? []) note('例句', example.en + '\n' + example.zh)
      for (const [k, v] of [
        ['口语', d.spokenVersion],
        ['书面', d.writtenVersion],
        ['通用', d.sharedVersion],
      ])
        if (v !== d.text && !d.alternatives?.some((option) => option.en === v)) note(k, v)
      for (const option of d.alternatives ?? []) {
        const label = [
          option.en === d.text ? '首选' : '表达',
          option.domainZh,
          { spoken: '口语', written: '书面' }[option.medium],
        ]
          .filter(Boolean)
          .join(' · ')
        note(
          label,
          [option.en, option.contextZh, option.meaningNotesZh, option.exampleEn]
            .filter(Boolean)
            .join('\n'),
        )
      }
      if (input.context !== input.text) note('原文', input.context)
      details.hidden = !more.childElementCount
      details.ontoggle = () => {
        $('summary').textContent = details.open ? '收起解释' : '展开解释'
      }
      actions.replaceChildren()
      hint.textContent = result.reused ? '来自已保存的释义' : 'AI 释义 · 尚未保存'
      if (result.saved) saved(result.saved)
      else
        button(
          result.updating ? '保存释义' : '＋ 加入 Revisit',
          async (b) => {
            b.disabled = true
            try {
              state.writing = true
              const result = await send({ action: 'save', token: state.token })
              if (alive()) saved(result)
            } catch (error) {
              fail(error)
              b.disabled = false
              b.textContent = '重试保存'
              if (!actions.querySelector('button:not(.primary)'))
                button('打开 MyLexicon', () => open())
            } finally {
              state.writing = false
              if (!alive()) void send({ action: 'discard', token: state.token }).catch(() => {})
            }
          },
          true,
        )
    }
    function saved(value) {
      hint.classList.remove('error')
      hint.textContent = value.collection === 'library' ? '已在 Library 中' : '✓ 已加入 Revisit'
      actions.replaceChildren()
      button('在 MyLexicon 中查看 ↗', () => open(value.entryId))
    }
    const quickId = id()
    async function collect() {
      if (state.requestId)
        void send({ action: 'cancel', requestId: state.requestId }).catch(() => {})
      state.requestId = undefined
      quick = true
      card.classList.add('toast')
      heading.textContent = meaning.textContent = ''
      actions.replaceChildren()
      hint.classList.remove('error')
      hint.textContent = '正在收藏…'
      try {
        const result = await send({ action: 'quick', requestId: quickId, input })
        if (!alive()) return
        state.token = result.token
        hint.textContent = result.existing
          ? '✓ 已收藏'
          : result.repeated
            ? '✓ 已记录再次遇见'
            : '✓ 已加入 Revisit'
        if (result.token) {
          const undo = button('撤销', async (b) => {
            b.disabled = true
            clearTimeout(state.timer)
            try {
              state.writing = true
              await send({ action: 'undo', token: state.token })
              hint.textContent = '已撤销'
              actions.replaceChildren()
              expire()
            } catch (error) {
              fail(error)
              b.disabled = false
            } finally {
              state.writing = false
              if (!alive()) void send({ action: 'discard', token: state.token }).catch(() => {})
            }
          })
          state.undoTimer = setTimeout(() => undo.remove(), 30000)
        }
        button('查看 ↗', () => open(result.saved.entryId))
        expire()
      } catch (error) {
        fail(error)
        button('重试', collect)
        button('打开 MyLexicon', () => open())
      }
    }
    async function lookup() {
      const requestId = (state.requestId = id())
      actions.replaceChildren()
      hint.classList.remove('error')
      hint.textContent = '正在查询…'
      button('先收藏', collect)
      try {
        const result = await send({ action: 'explain', requestId, input })
        if (!alive() || state.requestId !== requestId) {
          void send({ action: 'discard', token: result.token }).catch(() => {})
          return
        }
        state.token = result.token
        render(result)
      } catch (error) {
        if (!alive() || state.requestId !== requestId) return
        heading.textContent = input.text
        meaning.textContent = ''
        fail(error)
        button('重试', lookup)
        button('打开 MyLexicon', () => open())
      } finally {
        if (state.requestId === requestId) state.requestId = undefined
      }
    }
    async function translateText() {
      const requestId = (state.requestId = id())
      actions.replaceChildren()
      hint.classList.remove('error')
      hint.textContent = '正在翻译…'
      card.classList.add('translation')
      meaning.lang = /\p{Script=Han}/u.test(input.text) ? 'en' : 'zh-Hans'
      button('取消', close)
      try {
        const { translation } = await send({ action: 'translate', requestId, text: input.text })
        if (!alive() || state.requestId !== requestId) return
        if (typeof translation !== 'string' || !translation.trim())
          throw new Error('翻译未完成，请重试。')
        meaning.textContent = translation
        hint.textContent = ''
        actions.replaceChildren()
        button('复制', async (b) => {
          try {
            await navigator.clipboard.writeText(translation)
            b.textContent = '已复制'
          } catch {
            b.textContent = '请选中文字复制'
          }
        })
      } catch (error) {
        if (!alive() || state.requestId !== requestId) return
        meaning.textContent = ''
        fail(error)
        actions.replaceChildren()
        button('重试', translateText)
        button('打开 MyLexicon', () => open())
      } finally {
        if (state.requestId === requestId) state.requestId = undefined
      }
    }
    state.preview = (p) => {
      if (mode === 'translate') {
        if (typeof p?.translation === 'string' && p.translation.length > meaning.textContent.length)
          meaning.textContent = p.translation
        return
      }
      if (!p?.meaningZh) return
      if (/\p{Script=Han}/u.test(input.text)) heading.textContent = p.text
      meaning.textContent = p.meaningZh
      hint.textContent = '预览 · 正在补充释义…'
    }
    if (!input.text || input.text.length > 5000 || !/[a-z\p{Script=Han}]/iu.test(input.text)) {
      hint.textContent = '请选择英文或中文（最多 5000 字符）。'
      button('打开 MyLexicon', () => open())
    } else if (mode === 'translate') void translateText()
    else if (quick) void collect()
    else {
      heading.classList.toggle('sentence', input.text.length > 60)
      heading.textContent = input.text
      window.speechSynthesis?.getVoices()
      void lookup()
    }
    if (!panel) position()
  }
  globalThis.__myLexiconCapture = { show, translate, close }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return
    if (
      message.channel === 'mylexicon-preview' &&
      current?.requestId &&
      current.requestId === message.requestId
    )
      current.preview(message.preview)
    if (!panel && message.channel === 'mylexicon-input') respond(selection(message.text).input)
    if (!panel && message.channel === 'mylexicon-show') {
      const { input, rect } = selection(message.text)
      show(input, message.quick, rect)
      respond({ shown: true })
    }
  })
  const styles = `
    *{box-sizing:border-box}
    section{width:min(356px,calc(100vw - 20px));max-height:min(540px,calc(100vh - 24px));overflow:auto;overscroll-behavior:contain;padding:15px 18px 17px;font:14px/1.55 system-ui,-apple-system,"PingFang SC",sans-serif;color:#163f35;background:#fffef9;border:1px solid #d3dfd6;border-radius:16px;box-shadow:0 8px 36px #0c291f29;text-align:left;overflow-wrap:anywhere;direction:ltr;color-scheme:light}
    .panel{width:100%;box-shadow:none;max-height:none}
    header,footer,.sound{display:flex;align-items:center;gap:8px}
    header{color:#617b6d;font-size:11px}
    header b{font-weight:750;color:#2f6351;font-size:12px}
    .meta{min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
    h2{font:600 24px/1.2 Georgia,serif;margin:9px 0}
    .sentence{font:16px/1.45 Georgia,serif}
    h2,p{white-space:pre-wrap;margin:8px 0}
    .meaning{font-weight:600;font-size:17px;line-height:1.55}
    .hint{font-size:12px;color:#65786f}
    .error{color:#953f2c}
    button,summary{font:600 12px/1.5 system-ui,sans-serif;color:#245747;cursor:pointer}
    button{background:#eef3eb;border:0;padding:8px 11px;border-radius:8px}
    button:disabled{cursor:wait;opacity:.65}
    button:focus-visible,summary:focus-visible{outline:2px solid #257155;outline-offset:2px}
    .close{font:20px/1 system-ui;padding:2px;background:none;margin-left:auto}
    .primary,.playing{background:#225747;color:white}
    .sound,footer{flex-wrap:wrap}
    .sound button{padding:5px 8px;font-weight:500}
    footer{margin-top:12px}
    summary{padding:5px 0}
    .more{border-top:1px solid #dee6d9;padding:4px 0}
    strong{display:block;font-size:11px;color:#68826e;letter-spacing:.05em}
    .translation header b,.translation h2,.translation .sound,.translation .hint:empty{display:none}
    .translation header{float:right;margin-left:8px}
    .translation .meaning{font:16px/1.65 system-ui,sans-serif;margin:0}
    .translation footer{justify-content:flex-end}
    .toast{padding:10px 14px;width:fit-content;max-width:calc(100vw - 22px);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .toast header{order:3}.toast header b,.toast h2,.toast .sound,.toast .meaning{display:none}
    .toast footer,.toast .hint{margin:0}.toast .hint{font-size:14px}
  `
})()
