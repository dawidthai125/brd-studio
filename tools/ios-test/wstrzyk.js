// Test w prawdziwej aplikacji (powłoka Capacitor, symulator iPhone'a): nagrywa dwa podejścia, a po ponownym
// uruchomieniu aplikacji naciska ▶ przy obu. Wstrzykiwany do dist/index.html tylko w teście (uruchom.sh), nigdy w wydaniu.
// Mikrofon zastępuje generator tonu. Wynik: Documents/wynik-<faza>.json.
(() => {
  const LS = 'brd-test-ios'
  const st = JSON.parse(localStorage.getItem(LS) || '{"faza":1}')
  const out = { faza: st.faza, ua: navigator.userAgent, native: !!window.Capacitor?.isNativePlatform?.(), kroki: [], fetch: [], bledy: [] }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  addEventListener('error', (e) => out.bledy.push(String(e.message)))
  addEventListener('unhandledrejection', (e) => out.bledy.push('promise: ' + String(e.reason?.message ?? e.reason)))
  const until = async (fn, what, ms = 60000) => {
    const t = Date.now()
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('brak: ' + what); await sleep(100) }
  }
  const visible = (e) => e.getClientRects().length > 0
  const byText = (txt, root = document) => [...root.querySelectorAll('button,a')].find((e) => visible(e) && e.textContent.includes(txt))
  const row = (n) => [...document.querySelectorAll('.list-item')].find((e) => e.querySelector('.item-title')?.textContent.trim() === `Podejście ${n}`)

  if (st.faza === 1) {
    localStorage.setItem('brd-kalibracja-propozycja', '1'); localStorage.setItem('brd-odliczanie', '0'); localStorage.setItem('brd-tekst-przy-nagrywaniu', '0')
  }
  let hz = 440
  if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: new EventTarget() })
  navigator.mediaDevices.getUserMedia = async () => {
    return new AudioContext().createMediaStreamDestination().stream
  }
  // Ton powstaje w tym samym silniku dźwięku co nagrywanie: strumień między dwoma AudioContext w WebKit zniekształcał sygnał.
  AudioContext.prototype.createMediaStreamSource = function () {
    const g = this.createGain(), o = this.createOscillator(); g.gain.value = 0.3; o.frequency.value = hz; o.connect(g); o.start()
    out.sampleRate = this.sampleRate
    return g
  }
  // odpowiedzi dla plików z telefonu
  const f0 = window.fetch
  window.fetch = async (...a) => {
    const r = await f0(...a); const u = String(a[0]?.url ?? a[0])
    if (u.includes('_capacitor_file_')) out.fetch.push({ plik: u.split('.').pop(), status: r.status, ok: r.ok })
    return r
  }
  // każde źródło dźwięku: długość bufora i szczyt sygnału, który naprawdę wychodzi z grającego węzła
  let grane = []
  const start = AudioBufferSourceNode.prototype.start
  AudioBufferSourceNode.prototype.start = function (...a) {
    if (this.buffer && !(this.context instanceof OfflineAudioContext)) {
      const an = this.context.createAnalyser(); an.fftSize = 4096; this.connect(an)
      const g = { s: +this.buffer.duration.toFixed(2), szczyt: 0, hz: 0 }, t = new Float32Array(4096), q = new Float32Array(2048)
      const iv = setInterval(() => {
        an.getFloatTimeDomainData(t); const m = t.reduce((x, y) => Math.max(x, Math.abs(y)), 0)
        if (m > g.szczyt) { g.szczyt = +m.toFixed(4); an.getFloatFrequencyData(q); let k = 0; q.forEach((v, i) => { if (v > q[k]) k = i }); g.hz = Math.round(k * this.context.sampleRate / 4096) }
      }, 60)
      setTimeout(() => { clearInterval(iv); an.disconnect() }, 2500)
      grane.push(g)
    }
    return start.apply(this, a)
  }

  const record = async (ms, n, f) => {
    hz = f
    const b = await until(() => { const x = document.querySelector('.rec-btn'); return x && !x.disabled && x }, 'przycisk nagrywania')
    b.click(); await sleep(ms); document.querySelector('.rec-btn').click()
    await until(() => row(n), `Podejście ${n}`, 30000); await sleep(2500)
  }
  const play = async (n, s, f) => {
    const r = await until(() => row(n), `Podejście ${n}`)
    const b = await until(() => r.querySelector('[aria-label="Odsłuchaj podejście"]'), `▶ ${n}`)
    grane = []; b.click()
    await until(() => grane.some((g) => Math.abs(g.s - s) < 1.2 && g.szczyt > 0.01), 'dźwięk', 5000).catch(() => {}); await sleep(700)
    const stop = row(n).querySelector('[aria-label="Zatrzymaj podejście"]')
    const hit = grane.find((g) => Math.abs(g.s - s) < 1.2)
    out.kroki.push({ podejscie: n, gra: !!(stop && hit && hit.szczyt > 0.01 && Math.abs(hit.hz - f) < 40), przyciskStop: !!stop, grane, komunikat: document.querySelector('[class*=toast]')?.textContent ?? '' })
    stop?.click(); await sleep(400)
  }
  const proby = async () => { await play(1, 4, 440); await play(2, 8, 1000); await play(1, 4, 440) }

  const run = async () => {
    await until(() => document.querySelector('#root')?.children.length, 'aplikacja')
    if (st.faza === 1) {
      (await until(() => byText('Wejdź w trybie demo'), 'demo')).click()
      ;(await until(() => document.querySelector('.tab-fab'), 'plus')).click()
      const it = await until(() => [...document.querySelectorAll('.list-item')].find((e) => e.textContent.includes('Dym') && byText('Nagraj', e)), 'bit Dym')
      byText('Nagraj', it).click()
      ;(await until(() => byText('Zaczynam'), 'Zaczynam')).click()
      await until(() => location.hash.startsWith('#/p/'), 'projekt')
      await until(() => document.querySelector('[role=slider]'), 'studio')
      await record(4000, 1, 440); await record(8000, 2, 1000)
      st.hash = location.hash
    } else {
      location.hash = st.hash
      await until(() => document.querySelector('[role=slider]'), 'studio'); await until(() => row(2), 'Podejście 2'); await sleep(1500)
    }
    await proby()
    st.faza++; localStorage.setItem(LS, JSON.stringify(st))
  }
  run().catch((e) => { out.przerwane = e.message; out.ekran = document.body.innerText.slice(0, 1500) }).then(async () => {
    out.ok = !out.przerwane && out.kroki.length === 3 && out.kroki.every((k) => k.gra)
    window.__wynik = out
    if (out.native) await window.Capacitor.nativePromise('Filesystem', 'writeFile', { path: `wynik-${out.faza}.json`, directory: 'DATA', encoding: 'utf8', data: JSON.stringify(out, null, 1) })
  })
})()
