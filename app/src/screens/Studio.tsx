import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Check, Headphones, Pause, Play, Upload, Sparkles, Trash2, Star, Download, Wand2, Loader2, MoreHorizontal, Pencil, Music2, Disc3, Cloud, CloudUpload, Smartphone } from 'lucide-react'
import { getProject, updateProject, deleteProject, listAssets, listCatalog, setProjectBeat, uploadAsset, deleteAsset, assetUrl, limitError, cloudCopy, getCloudLimits, BEAT_GEN, type Asset } from '../lib/api'
import { useNotes, LyricsCard, Prompter, BuySlot, countdownSecs, setCountdownSecs, openLyricsOnRec, setOpenLyricsOnRec } from '../components/Lyrics'
import { Player, Recorder, removeBleedOn, setRemoveBleed, calibrateLatency, calibratedLatency, clearCalibration, loadBuffer, vocalAfterChain, DUCK_DB, peaks, renderMix, toWav, fmtTime, defaultMix, type MixSettings } from '../lib/audio'
import { master as runMaster } from '../lib/master'
import { vocalEq } from '../lib/spectrum'
import { neededVocalGain, tooQuiet, VOCAL_GAIN_MAX, mono, fitPeak } from '../lib/levels'
import { saveFile } from '../lib/save'
import { brdTune, estimateKey, keyId, keyName, parseKey, NOTES, type Key } from '../lib/tune'
import { Sheet, Switch, TopBar, Wave, useData, useToast, errText, ask } from '../components/ui'
import { BeatRow, beatName, beatInfo, pickAndUploadBeat, BEAT_ACCEPT } from './Beats'

const mixKey = (id: string) => `brd-mix-${id}`
const mainKey = (id: string) => `brd-main-take-${id}`

async function download(blob: Blob, name: string, toast: (t: string, err?: boolean) => void) {
  try {
    const r = await saveFile(blob, name)
    if (r === 'downloaded') toast('Plik zapisany w Pobranych')
  } catch (e) { toast(`Nie udało się zapisać pliku: ${errText(e)}`, true) }
}

// Kolejny numer podejścia: po usunięciu któregoś nie powtarzaj istniejącej nazwy.
const nextTakeNo = (takes: Asset[]) =>
  Math.max(takes.length, ...takes.map((t) => Number(/(\d+)$/.exec(String(t.meta.name ?? ''))?.[1] ?? 0))) + 1

const CAL_HINT = 'brd-kalibracja-propozycja'
export default function Studio() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const [project] = useData(() => getProject(id), [id])
  const [assets] = useData(() => listAssets({ projectId: id }), [id])
  const [allBeats] = useData(() => listAssets({ kind: 'beat' }))
  const [catalog] = useData(() => listCatalog())

  const beat = useMemo(() => (project?.catalog_beat_id ? catalog?.find((a) => a.id === project.catalog_beat_id) : allBeats?.find((a) => a.id === project?.beat_asset_id)) ?? null, [allBeats, catalog, project])
  const takes = useMemo(() => assets?.filter((a) => a.kind === 'take') ?? [], [assets])
  const masters = useMemo(() => assets?.filter((a) => a.kind === 'master') ?? [], [assets])
  const [mainId, setMainId] = useState<string | null>(() => localStorage.getItem(mainKey(id)))
  const mainTake = takes.find((t) => t.id === mainId) ?? takes[0] ?? null
  const mainTakeId = useRef<string | null>(null)
  mainTakeId.current = mainTake?.id ?? null

  // bufory audio
  const [beatBuf, setBeatBuf] = useState<AudioBuffer | null>(null)
  const [vocBuf, setVocBuf] = useState<AudioBuffer | null>(null)
  useEffect(() => { setBeatBuf(null); if (beat) assetUrl(beat).then((u) => { if (u) return loadBuffer(u).then(setBeatBuf) }).catch(() => toast('Nie udało się wczytać bitu', true)) }, [beat?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // vocBufFor: id podejścia, z którego pochodzi vocBuf (po zmianie podejścia stary bufor jest jeszcze przez chwilę w stanie)
  const vocBufFor = useRef<string | null>(null)
  useEffect(() => {
    setVocBuf(null); vocBufFor.current = null
    const tid = mainTake?.id
    if (mainTake) assetUrl(mainTake).then((u) => { if (u) return loadBuffer(u).then((b) => { if (tid !== mainTakeId.current) return; vocBufFor.current = tid ?? null; setVocBuf(b) }) }).catch(() => {})
  }, [mainTake?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const beatPeaks = useMemo(() => (beatBuf ? peaks(beatBuf, 72) : null), [beatBuf])

  // miks
  const [mix, setMix] = useState<MixSettings>(() => ({ ...defaultMix, ...JSON.parse(localStorage.getItem(mixKey(id)) || '{}') }))
  useEffect(() => localStorage.setItem(mixKey(id), JSON.stringify(mix)), [id, mix])
  const vocalMix = { ...mix, vocalOffset: mix.vocalOffset - Number(mainTake?.meta.latency ?? 0) }
  // Ostatni komunikat po zapisie nagrania – auto-balans dokleja się do niego zamiast go zasłonić (np. ostrzeżenie o przesterze).
  const lastSaveMsg = useRef<{ msg: string; at: number } | null>(null)
  // Auto-balans: przy pierwszym użyciu podejścia ustaw wokal ~3 dB nad bitem (suwak dalej do ręcznej korekty).
  useEffect(() => {
    if (!vocBuf || !beatBuf || !mainTake || vocBufFor.current !== mainTake.id) return // bufor jeszcze z poprzedniego podejścia
    const k = mixKey(id) + '-auto-' + mainTake.id
    if (localStorage.getItem(k)) return
    localStorage.setItem(k, '1')
    const chs = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i))
    const tid = mainTake.id
    void vocalAfterChain(vocBuf, mix.polish).then((v) => {
    if (tid !== mainTakeId.current) return
    // mierzone po „Wygładzeniu” (kompresor działa różnie zależnie od głosu – stała poprawka nie wystarczała)
    // przy duckingu bit pod wokalem jest ciszej – cel +3 dB liczony względem ściszonego bitu
    const beatUnderVocal = mix.beatGain * (mix.duck ? Math.pow(10, DUCK_DB / 20) : 1)
    const need = neededVocalGain(v, mono(chs(beatBuf)), vocBuf.sampleRate, beatUnderVocal, beatBuf.sampleRate)
    if (need == null) return
    const g = Math.round(Math.min(VOCAL_GAIN_MAX, Math.max(0.3, need)) * 100) / 100
    const quiet = tooQuiet(need)
    const changed = Math.abs(g - mix.vocalGain) >= 0.05
    if (changed) setMix((m) => ({ ...m, vocalGain: g }))
    const note = quiet ? 'Nagranie jest bardzo ciche – nawet na maksymalnym suwaku wokal będzie pod bitem. Nagraj bliżej mikrofonu.'
      : changed ? 'Wyrównałem głośność wokalu do bitu.' : ''
    if (!note) return
    const prev = lastSaveMsg.current && performance.now() - lastSaveMsg.current.at < 5000 ? lastSaveMsg.current.msg : ''
    lastSaveMsg.current = null
    toast(prev ? `${prev} ${note}` : note, quiet)
    }).catch(() => {})
  }, [vocBuf, beatBuf, mainTake?.id, mix.polish, mix.duck]) // eslint-disable-line react-hooks/exhaustive-deps
  // Suwak Wokal ruszony ręcznie = nie przeliczaj go sam przy przełączaniu Wygładzenia / ściszania bitu.
  const manualKey = (tid: string) => mixKey(id) + '-manual-' + tid
  const toggleAuto = (patch: Partial<MixSettings>) => {
    if (mainTake && !localStorage.getItem(manualKey(mainTake.id))) localStorage.removeItem(mixKey(id) + '-auto-' + mainTake.id)
    setMix((m) => ({ ...m, ...patch }))
  }

  // BRD TUNE: tonacja z opisu bitu, a gdy go brak – z analizy bitu (tylko przy wyraźnym wyniku)
  const [beatKey, setBeatKey] = useState<{ key: Key | null; from: 'opis' | 'analiza' | 'brak' } | null>(null)
  useEffect(() => {
    setBeatKey(null)
    const k = parseKey((beat?.meta.key as string) ?? project?.musical_key)
    if (k) { setBeatKey({ key: k, from: 'opis' }); return }
    if (!beatBuf) return
    let live = true
    estimateKey(beatBuf).then((r) => { if (live) setBeatKey(r.margin >= 0.08 ? { key: r.key, from: 'analiza' } : { key: null, from: 'brak' }) })
    return () => { live = false }
  }, [beatBuf, beat?.id, project?.musical_key]) // eslint-disable-line react-hooks/exhaustive-deps
  const tuneKey: Key | null = mix.tuneKey === 'auto' ? beatKey?.key ?? null : mix.tuneKey === 'chromatic' ? null : parseKey(mix.tuneKey)
  const [tuned, setTuned] = useState<{ sig: string; buf: AudioBuffer } | null>(null)
  const tuneSig = `${mainTake?.id}|${tuneKey ? keyId(tuneKey) : 'chr'}|${mix.tuneSpeed}`
  const tuneReady = !mix.tune || (mix.tuneKey === 'auto' && !beatKey) ? false : tuned?.sig === tuneSig
  useEffect(() => {
    if (!mix.tune || !vocBuf || (mix.tuneKey === 'auto' && !beatKey) || tuned?.sig === tuneSig) return
    let live = true
    brdTune(vocBuf, tuneKey, mix.tuneSpeed).then((buf) => { if (live) setTuned({ sig: tuneSig, buf }) }).catch(() => toast('BRD TUNE nie zadziałał na tym nagraniu', true))
    return () => { live = false }
  }, [mix.tune, vocBuf, tuneSig, beatKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const tuning = mix.tune && !!vocBuf && !tuneReady
  const vocal = mix.tune ? (tuneReady ? tuned!.buf : null) : vocBuf
  const eq = useMemo(() => (mix.polish && vocal ? vocalEq(vocal) : null), [vocal, mix.polish])

  // odtwarzanie
  const player = useRef(new Player())
  const [playing, setPlaying] = useState<'beat' | 'mix' | null>(null)
  const [pos, setPos] = useState(0)
  useEffect(() => {
    player.current.onEnd = () => { setPlaying(null); setPos(0) }
    let raf = 0
    const tick = () => { if (player.current.playing) setPos(player.current.position()); raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); player.current.stop() }
  }, [])
  const toggle = (what: 'beat' | 'mix') => {
    if (playing) { player.current.stop(); setPlaying(null); if (playing === what) return }
    player.current.play(beatBuf, what === 'mix' ? vocal : null, vocalMix, 0); setPlaying(what)
  }

  // tekst utworu i pełnoekranowy notatnik
  const notesApi = useNotes(id)
  const [noteId, setNoteId] = useState<string | null>(() => localStorage.getItem(`brd-note-${id}`))
  useEffect(() => { if (noteId) localStorage.setItem(`brd-note-${id}`, noteId) }, [id, noteId])
  const [prompterOpen, setPrompterOpen] = useState(false)
  const [countSecs, setCountSecsState] = useState(countdownSecs)
  const [lyricsOnRec, setLyricsOnRec] = useState(openLyricsOnRec)

  // nagrywanie
  const rec = useRef<Recorder | null>(null)
  const [recState, setRecState] = useState<'idle' | 'count' | 'on' | 'saving'>('idle')
  const [count, setCount] = useState(0)
  const countTimer = useRef<number | null>(null)
  const cancelCount = () => {
    if (countTimer.current) clearInterval(countTimer.current)
    countTimer.current = null; setCount(0)
    rec.current?.close(); rec.current = null; setRecState('idle')
  }
  useEffect(() => () => { if (countTimer.current) clearInterval(countTimer.current) }, [])
  const [bleedOn, setBleedOn] = useState(removeBleedOn)
  const [recT, setRecT] = useState(0)
  const [level, setLevel] = useState(0)
  const [tooLoud, setTooLoud] = useState(false)
  useEffect(() => {
    if (recState !== 'on') return
    const t0 = performance.now(); let raf = 0
    const tick = () => { setRecT((performance.now() - t0) / 1000); setLevel(rec.current?.level() ?? 0); setTooLoud(performance.now() - (rec.current?.clipAt ?? -1e9) < 1500); raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [recState])
  useEffect(() => () => rec.current?.close(), [])

  const startRec = async (skipCalHint = false) => {
    // Pierwsze nagranie bez kalibracji: zaproponuj pomiar (bez niej wokal bywa kilkadziesiąt ms za bitem).
    if (!skipCalHint && !cal && !localStorage.getItem(CAL_HINT)) { localStorage.setItem(CAL_HINT, '1'); setCalFirst(true); setCalOpen(true); return }
    if (recState !== 'idle') return
    player.current.stop(); setPlaying(null)
    if (lyricsOnRec) setPrompterOpen(true)
    // mikrofon otwierany przed odliczaniem – pytanie o zgodę nie przerywa odliczania
    try { rec.current = new Recorder(); await rec.current.open() }
    catch { toast('Brak dostępu do mikrofonu. Zezwól w ustawieniach telefonu.', true); rec.current?.close(); rec.current = null; return }
    const begin = () => {
      try { rec.current!.start(beatBuf, mix.beatGain); setRecState('on') }
      catch { toast('Nie udało się zacząć nagrywania.', true); rec.current?.close(); rec.current = null; setRecState('idle') }
    }
    const n = countdownSecs()
    if (n <= 0) { begin(); return }
    let left = n
    setRecState('count'); setCount(left)
    countTimer.current = window.setInterval(() => {
      left -= 1
      if (left > 0) { setCount(left); return }
      if (countTimer.current) clearInterval(countTimer.current)
      countTimer.current = null; setCount(0); begin()
    }, 1000)
  }
  // Android/iOS odcinają mikrofon aplikacji w tle – zamiast nagrywać ciszę, zapisz nagranie do tego miejsca.
  const leftApp = useRef(false)
  useEffect(() => {
    if (recState === 'count') {
      const onHide = () => { if (document.hidden) cancelCount() }
      document.addEventListener('visibilitychange', onHide)
      return () => document.removeEventListener('visibilitychange', onHide)
    }
    if (recState !== 'on') return
    const onHide = () => { if (document.hidden) { leftApp.current = true; void stopRec() } }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [recState]) // eslint-disable-line react-hooks/exhaustive-deps

  // Nagranie czekające na wysyłkę: nieudany zapis (np. brak sieci w tle) nie może zgubić podejścia.
  type PendingTake = { blob: Blob; meta: Record<string, unknown>; msg: string; left: boolean; deferred: boolean }
  const [pending, setPending] = useState<PendingTake | null>(null)
  const [pendingBusy, setPendingBusy] = useState(false)
  const saveTake = async (p: PendingTake) => {
    setPendingBusy(true)
    try {
      const t = await uploadAsset(p.blob, 'take', id, p.meta, 'record')
      setPending(null)
      setMainId(t.id); localStorage.setItem(mainKey(id), t.id)
      const msg = p.left ? 'Nagrywanie zatrzymane, bo wyszedłeś z aplikacji. ' + p.msg : p.msg
      lastSaveMsg.current = { msg: /[.!?]$/.test(msg) ? msg : msg + '.', at: performance.now() }
      toast(msg)
    } catch (e) {
      setPending({ ...p, deferred: false })
      toast(`Nie udało się zapisać nagrania (${errText(e)}). Nagranie czeka – możesz zapisać je ponownie.`, true)
    } finally { setPendingBusy(false) }
  }
  // wysyłka odłożona z tła: po powrocie do aplikacji; nieudana: po odzyskaniu internetu albo przyciskiem
  useEffect(() => {
    if (!pending || pendingBusy) return
    const retry = () => { if (!document.hidden && navigator.onLine) void saveTake(pending) }
    if (pending.deferred) { retry(); document.addEventListener('visibilitychange', retry) }
    window.addEventListener('online', retry)
    return () => { document.removeEventListener('visibilitychange', retry); window.removeEventListener('online', retry) }
  }, [pending, pendingBusy]) // eslint-disable-line react-hooks/exhaustive-deps

  const stopRec = async () => {
    if (!rec.current || recState !== 'on') return
    setRecState('saving')
    try {
      const blob = await rec.current.stop()
      const latency = rec.current.latency, bleed = rec.current.bleedDb, clipped = rec.current.clipped
      rec.current.close()
      const buf = await loadBuffer(blob)
      const p: PendingTake = {
        blob, left: leftApp.current, deferred: false,
        meta: { name: `Podejście ${nextTakeNo(takes)}`, duration: Math.round(buf.duration * 10) / 10, latency, ...(bleed ? { bleed_removed_db: bleed } : {}), ...(clipped ? { clipped: true } : {}) },
        msg: (bleed ? `Nagranie zapisane. Usunięto bit z mikrofonu (−${bleed} dB).` : 'Nagranie zapisane.') + (clipped ? ' Uwaga: w nagraniu jest przester – nagraj ciszej albo odsuń telefon.' : ''),
      }
      // W tle system może odciąć sieć – wyślij dopiero po powrocie do aplikacji (efekt wyżej).
      if (document.hidden) setPending({ ...p, deferred: true }); else await saveTake(p)
    } catch (e) { toast(errText(e), true) } finally { setRecState('idle'); setRecT(0); setLevel(0); setTooLoud(false); leftApp.current = false }
  }

  // kalibracja opóźnienia (głośnik → mikrofon)
  const [calOpen, setCalOpen] = useState(false)
  const [cal, setCal] = useState<number | null>(calibratedLatency)
  const [calFirst, setCalFirst] = useState(false)
  const [calBusy, setCalBusy] = useState(false)
  const runCal = async () => {
    setCalBusy(true)
    try { const d = await calibrateLatency(); setCal(d); toast(`Opóźnienie: ${Math.round(d * 1000)} ms – zapisane`) } catch (e) { toast(errText(e), true) } finally { setCalBusy(false) }
  }

  // kopie masterów w chmurze (5 projektów na konto, kolejne za coiny)
  const [cloud, reloadCloud] = useData(getCloudLimits)
  const [copying, setCopying] = useState<string | null>(null)
  const saveToCloud = async (m: Asset) => {
    setCopying(m.id)
    try { await cloudCopy(m); toast('Kopia zapisana w chmurze'); reloadCloud() } catch (e) { toast(errText(e), true) } finally { setCopying(null) }
  }

  // eksport i master
  const [busy, setBusy] = useState<'export' | 'master' | null>(null)
  const [mixedOnce, setMixedOnce] = useState(() => localStorage.getItem(mixKey(id) + '-done') === '1')
  const exportMix = async () => {
    setBusy('export')
    try {
      const mixBuf = await renderMix(beatBuf, vocal, vocalMix)
      // bez tego głośny wokal + bit dają w pliku twardy przester (WAV obcina > 0 dBFS)
      const cut = fitPeak(Array.from({ length: mixBuf.numberOfChannels }, (_, i) => mixBuf.getChannelData(i)))
      await download(toWav(mixBuf), `${project?.title || 'BRD'} - miks.wav`, toast)
      if (cut > 0) toast(`Miks był za głośny – ściszyłem cały plik o ${cut.toString().replace('.', ',')} dB, żeby nie było przesteru. Głośność do publikacji ustawi Master.`)
      setMixedOnce(true); localStorage.setItem(mixKey(id) + '-done', '1')
    } catch (e) { toast(errText(e), true) } finally { setBusy(null) }
  }
  const [loud, setLoud] = useState<'stream' | 'club'>('stream')
  const [masterStep, setMasterStep] = useState('')
  const master = async () => {
    setBusy('master')
    try {
      const mixBuf = await renderMix(beatBuf, vocal, vocalMix)
      const r = await runMaster(mixBuf, { targetLufs: loud === 'stream' ? -14 : -11, ceilingDbtp: -1, reference: beatBuf }, setMasterStep)
      setMasterStep('Zapisuję')
      await uploadAsset(toWav(r.buffer), 'master', id, { name: 'Master', lufs: r.lufs, true_peak: r.truePeak, target: loud, tone: r.tone, tone_gap: r.toneGap, duration: Math.round(r.buffer.duration) }, 'render')
      toast(`Master gotowy: ${r.lufs} LUFS`)
      setMixedOnce(true); localStorage.setItem(mixKey(id) + '-done', '1')
    } catch (e) { toast(limitError(e) ?? errText(e), true) } finally { setBusy(null); setMasterStep('') }
  }

  // wybór bitu
  const [pickOpen, setPickOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const setBeat = async (a: Asset) => {
    await setProjectBeat(id, a)
    setPickOpen(false)
  }
  const onFile = async (f?: File) => {
    if (file.current) file.current.value = '' // ten sam plik drugi raz też ma zadziałać
    if (!f) return
    toast('Wgrywam bit…')
    try { const a = await pickAndUploadBeat(f, id); await setBeat(a); toast(a.meta.existing ? 'Ten bit już był w Moich bitach – ustawiłem go w projekcie' : 'Bit dodany') } catch (e) { toast(errText(e), true) }
  }

  if (project === null) return <div className="screen no-tabs"><TopBar title="Projekt" back /><div className="empty">Nie ma takiego projektu.</div></div>

  const done = [!!beat, takes.length > 0, mixedOnce || masters.length > 0, masters.length > 0]
  const now = done.findIndex((d) => !d)
  const stepCls = (i: number) => (done[i] ? 'done' : i === now ? 'now' : '')
  const progress = playing && beatBuf ? pos / beatBuf.duration : 0
  const masterLimit = notesApi.limits?.masters ?? 5
  const projectInCloud = !!cloud?.used.includes(id)
  const cloudFull = !!cloud && !projectInCloud && cloud.used.length >= cloud.projects
  const mastersFull = masters.length >= masterLimit
  const stopAll = () => {
    if (recState === 'count') cancelCount()
    else if (recState === 'on') void stopRec()
    if (playing) { player.current.stop(); setPlaying(null) }
  }

  return (
    <div className="screen no-tabs">
      <TopBar title={project?.title ?? ''} back backTo="/" right={<button className="icon-btn" onClick={() => setMenuOpen(true)} aria-label="Więcej"><MoreHorizontal size={20} /></button>} />
      <div className="steps">
        {['Bit', 'Nagraj', 'Miks', 'Master'].map((s, i) => <div key={s} className={'step ' + stepCls(i)}><div className="bar" />{s}</div>)}
      </div>

      {/* 1. BIT */}
      <section className="card stage">
        <div className="stage-head">
          <span className={'stage-num ' + stepCls(0)}>{done[0] ? <Check size={16} /> : 1}</span>
          <h2>Bit</h2>
          {beat && <button className="btn sm" onClick={() => setPickOpen(true)}>Zmień</button>}
        </div>
        {beat ? (
          <>
            <div className="row" style={{ marginBottom: 10 }}>
              <button className="icon-btn play" onClick={() => toggle('beat')} disabled={!beatBuf} aria-label="Odsłuch bitu">
                {playing === 'beat' ? <Pause size={20} /> : beatBuf ? <Play size={20} style={{ marginLeft: 2 }} /> : <Loader2 size={18} className="spin" />}
              </button>
              <div className="grow"><div className="item-title ellipsis">{beatName(beat)}</div><div className="item-sub">{beatInfo(beat)}</div></div>
            </div>
            <Wave data={beatPeaks} progress={playing === 'beat' ? progress : 0} height={48} />
          </>
        ) : (
          <div className="stack">
            <p className="muted" style={{ margin: 0 }}>Na czym nagrywasz? Wybierz bit z katalogu BRD Studio albo wgraj własny.</p>
            <button className="btn primary block" onClick={() => setPickOpen(true)}><Disc3 size={18} />Katalog bitów BRD Studio</button>
            <div className="row">
              <button className="btn grow" onClick={() => setPickOpen(true)}><Music2 size={18} />Moje bity</button>
              <button className="btn grow" onClick={() => file.current?.click()}><Upload size={18} />Wgraj</button>
            </div>
            {BEAT_GEN && <button className="btn block" onClick={() => nav(`/generuj?p=${id}`)}><Sparkles size={18} />Wygeneruj z opisu<span className="tag">1 coin</span></button>}
          </div>
        )}
      </section>

      <LyricsCard projectId={id} api={notesApi} activeId={noteId} setActiveId={setNoteId} onOpen={() => setPrompterOpen(true)} />

      {/* 2. NAGRAJ */}
      <section className={'card stage' + (!done[0] ? ' locked' : '')}>
        <div className="stage-head"><span className={'stage-num ' + stepCls(1)}>{done[1] ? <Check size={16} /> : 2}</span><h2>Nagraj wokal</h2></div>
        <div className="row small muted" style={{ marginBottom: 8 }}><Headphones size={16} /><span className="grow">Najlepiej w słuchawkach. Bez nich aplikacja usunie bit z nagrania.</span>
          <button className="small grad-text" style={{ fontWeight: 700, whiteSpace: 'nowrap' }} onClick={() => setCalOpen(true)}>{cal ? `${Math.round(cal * 1000)} ms` : 'Kalibruj'}</button></div>
        <div className="rec-wrap">
          <button className={'rec-btn' + (recState === 'on' || recState === 'count' ? ' on' : '')} disabled={!done[0] || recState === 'saving'}
            onClick={recState === 'on' ? stopRec : recState === 'count' ? cancelCount : () => void startRec()} aria-label={recState === 'idle' ? 'Nagrywaj' : 'Zatrzymaj'}>
            <span className="core" />
          </button>
          <div className="timer">{recState === 'saving' ? (bleedOn && beatBuf ? 'Czyszczę i zapisuję…' : 'Zapisuję…') : recState === 'count' ? `Start za ${count}` : fmtTime(recT)}</div>
          <div className="meter"><div style={{ width: `${level * 100}%`, ...(tooLoud ? { background: '#FF5A5A' } : {}) }} /></div>
          {tooLoud && <div className="small" style={{ color: '#FF5A5A', fontWeight: 700, marginTop: 6 }}>Za głośno – odsuń telefon albo nagraj ciszej</div>}
        </div>
        <label className="row small" style={{ marginTop: 10 }}><span className="grow"><b>Odliczanie przed nagrywaniem</b><br /><span className="muted">Czas na przygotowanie po naciśnięciu „Nagrywaj”.</span></span>
          <select className="input" style={{ padding: '6px 8px', width: 'auto' }} value={countSecs} disabled={recState !== 'idle'}
            onChange={(e) => { const v = +e.target.value; setCountSecsState(v); setCountdownSecs(v) }}>
            <option value={0}>Wył.</option>
            {Array.from({ length: 10 }, (_, i) => i + 1).map((v) => <option key={v} value={v}>{v} s</option>)}
          </select></label>
        <div className="row small" style={{ marginTop: 10 }}><span className="grow"><b>Tekst na pełnym ekranie przy nagrywaniu</b><br /><span className="muted">Notatnik otwiera się od razu po naciśnięciu „Nagrywaj”.</span></span>
          <Switch on={lyricsOnRec} onChange={(v) => { setLyricsOnRec(v); setOpenLyricsOnRec(v) }} /></div>
        <div className="row small" style={{ marginTop: 10 }}><span className="grow"><b>Usuń bit z mikrofonu</b><br /><span className="muted">Gdy nagrywasz bez słuchawek, odejmuje bit, który wpadł do nagrania.</span></span>
          <Switch on={bleedOn} onChange={(v) => { setBleedOn(v); setRemoveBleed(v) }} /></div>
        {pending && (
          <div className="list-item" style={{ padding: 10, marginTop: 16 }}>
            <div className="grow"><div className="item-title small">{String(pending.meta.name)} – niezapisane</div><div className="item-sub">Nagranie jest w telefonie, czeka na wysłanie.</div></div>
            <button className="btn sm primary" disabled={pendingBusy} onClick={() => void saveTake(pending)}>{pendingBusy ? <Loader2 size={16} className="spin" /> : 'Zapisz ponownie'}</button>
          </div>
        )}
        {takes.length > 0 && <div className="section-title" style={{ marginTop: 16 }}>Podejścia</div>}
        {takes.map((t) => (
          <div key={t.id} className="list-item" style={{ padding: 10 }}>
            <button className="icon-btn" onClick={() => { setMainId(t.id); localStorage.setItem(mainKey(id), t.id) }} aria-label="Wybierz jako główne">
              <Star size={18} fill={t.id === mainTake?.id ? '#FFC24D' : 'none'} color={t.id === mainTake?.id ? '#FFC24D' : 'currentColor'} />
            </button>
            <div className="grow"><div className="item-title small">{(t.meta.name as string) ?? 'Podejście'}</div><div className="item-sub">{fmtTime(Number(t.duration_s ?? 0))}{t.id === mainTake?.id ? ' · w miksie' : ''}{t.meta.clipped ? ' · przester' : ''}</div></div>
            <button className="icon-btn" onClick={async () => { if (await ask({ title: 'Usunąć to podejście?', ok: 'Usuń', danger: true })) await deleteAsset(t) }} aria-label="Usuń"><Trash2 size={18} /></button>
          </div>
        ))}
      </section>

      {/* 3. MIKS */}
      <section className={'card stage' + (!done[1] ? ' locked' : '')}>
        <div className="stage-head">
          <span className={'stage-num ' + stepCls(2)}>{done[2] ? <Check size={16} /> : 3}</span><h2>Miks</h2>
          <button className="icon-btn play" disabled={!vocal} onClick={() => toggle('mix')} aria-label="Odsłuch miksu">{playing === 'mix' ? <Pause size={20} /> : <Play size={20} style={{ marginLeft: 2 }} />}</button>
        </div>
        <div className="slider-row"><span className="small muted">Bit</span><input type="range" min={0} max={1.2} step={0.01} value={mix.beatGain} onChange={(e) => setMix({ ...mix, beatGain: +e.target.value })} /><span className="small">{Math.round(mix.beatGain * 100)}</span></div>
        <div className="slider-row"><span className="small muted">Wokal</span><input type="range" min={0} max={VOCAL_GAIN_MAX} step={0.01} value={mix.vocalGain} onChange={(e) => { if (mainTake) localStorage.setItem(manualKey(mainTake.id), '1'); setMix({ ...mix, vocalGain: +e.target.value }) }} /><span className="small">{Math.round(mix.vocalGain * 100)}</span></div>
        <div className="slider-row"><span className="small muted">Przesunięcie</span><input type="range" min={-0.3} max={0.3} step={0.005} value={mix.vocalOffset} onChange={(e) => setMix({ ...mix, vocalOffset: +e.target.value })} /><span className="small">{Math.round(mix.vocalOffset * 1000)}ms</span></div>
        <div className="row" style={{ marginTop: 14 }}><div className="grow"><div style={{ fontWeight: 700 }}>Wygładzenie wokalu</div><div className="small muted">Filtr dołu, obecność, kompresja, tłumienie syczących „s”{eq ? ` · dopasowane do głosu: obecność +${eq.presenceDb.toLocaleString('pl-PL')} dB${eq.mudDb < 0 ? `, buczenie ${eq.mudDb.toLocaleString('pl-PL')} dB` : ''}` : ''}</div></div><Switch on={mix.polish} onChange={(v) => toggleAuto({ polish: v })} /></div>
        <div className="row" style={{ marginTop: 14 }}><div className="grow"><div style={{ fontWeight: 700 }}>Ściszaj bit pod wokalem</div><div className="small muted">Bit cichnie o 3,5 dB, gdy śpiewasz – wokal jest wyraźniejszy</div></div><Switch on={mix.duck} onChange={(v) => toggleAuto({ duck: v })} /></div>
        <div className="slider-row" style={{ marginTop: 10 }}><span className="small muted">Pogłos</span><input type="range" min={0} max={0.5} step={0.01} value={mix.reverb} onChange={(e) => setMix({ ...mix, reverb: +e.target.value })} /><span className="small">{Math.round(mix.reverb * 200)}%</span></div>
        <div className="row" style={{ marginTop: 14 }}>
          <div className="grow"><div style={{ fontWeight: 700 }}>BRD TUNE {tuning && <Loader2 size={14} className="spin" style={{ verticalAlign: -2 }} />}</div>
            <div className="small muted">{tuning ? 'Stroję wokal…' : 'Strojenie wokalu do tonacji bitu'}</div></div>
          <Switch on={mix.tune} onChange={(v) => { player.current.stop(); setPlaying(null); setMix({ ...mix, tune: v }) }} />
        </div>
        {mix.tune && <div className="stack" style={{ marginTop: 10 }}>
          <div className="seg">
            <button className={mix.tuneSpeed === 'natural' ? 'on' : ''} onClick={() => setMix({ ...mix, tuneSpeed: 'natural' })}>Naturalnie</button>
            <button className={mix.tuneSpeed === 'hard' ? 'on' : ''} onClick={() => setMix({ ...mix, tuneSpeed: 'hard' })}>Mocny efekt</button>
          </div>
          <label className="row small" style={{ gap: 10 }}>
            <span className="muted">Tonacja</span>
            <select className="input grow" style={{ padding: '8px 10px' }} value={mix.tuneKey} onChange={(e) => setMix({ ...mix, tuneKey: e.target.value })}>
              <option value="auto">{beatKey === null ? 'Z bitu (sprawdzam…)' : beatKey.key ? `Z bitu: ${keyName(beatKey.key)}${beatKey.from === 'analiza' ? ' (rozpoznana)' : ''}` : 'Z bitu: niepewna → półtony'}</option>
              <option value="chromatic">Wszystkie półtony</option>
              {[false, true].flatMap((minor) => NOTES.map((_, r) => ({ root: r, minor }))).map((k) => <option key={keyId(k)} value={keyId(k)}>{keyName(k)}</option>)}
            </select>
          </label>
        </div>}
        <div className="spacer" />
        <button className="btn block" disabled={!vocal || busy !== null} onClick={exportMix}>{busy === 'export' ? <Loader2 size={18} className="spin" /> : <Download size={18} />}Eksportuj miks (WAV)</button>
      </section>

      {/* 4. MASTER */}
      <section className={'card stage' + (!done[1] ? ' locked' : '')}>
        <div className="stage-head"><span className={'stage-num ' + stepCls(3)}>{done[3] ? <Check size={16} /> : 4}</span><h2>Master</h2></div>
        <p className="muted small" style={{ marginTop: 0 }}>Barwa, kompresja i limiter. Wyrównana głośność, bez przesterów na szczytach.</p>
        <div className="seg" style={{ marginBottom: 12 }}>
          <button className={loud === 'stream' ? 'on' : ''} onClick={() => setLoud('stream')}>Streaming · -14 LUFS</button>
          <button className={loud === 'club' ? 'on' : ''} onClick={() => setLoud('club')}>Głośno · -11 LUFS</button>
        </div>
        <div className="row small muted" style={{ marginBottom: 8 }}><span className="grow">Zapisane mastery: {masters.length}/{masterLimit}</span>
          {mastersFull && <BuySlot projectId={id} kind="masters" cost={notesApi.limits?.slotCost ?? 1} onDone={notesApi.reloadLimits} />}</div>
        {mastersFull && <p className="small muted" style={{ marginTop: 0 }}>Brak miejsca na kolejny master w tym projekcie. Usuń stary albo dokup miejsce.</p>}
        <button className="btn primary block" disabled={!vocal || busy !== null || mastersFull} onClick={master}>{busy === 'master' ? <><Loader2 size={18} className="spin" />{masterStep || 'Robię master'}…</> : <><Wand2 size={18} />Zrób master</>}</button>
        <div className="row small muted" style={{ marginBottom: 10, alignItems: 'flex-start', gap: 8 }}><Smartphone size={16} style={{ flex: 'none', marginTop: 1 }} />
          <span className="grow">Nagrania i mastery są zapisane w tym telefonie. Usunięcie aplikacji je kasuje – ważny master zapisz w chmurze.
            {cloud && <> Kopie w chmurze: {cloud.used.length}/{cloud.projects} projektów{projectInCloud ? ' (ten projekt już jest)' : ''}.</>}</span></div>
        {cloudFull && masters.some((m) => m.meta.local && !m.meta.cloud_id) && <div className="row small muted" style={{ marginBottom: 8 }}>
          <span className="grow">Brak miejsca w chmurze na kolejny projekt.</span>
          <BuySlot projectId={id} kind="cloud_projects" cost={cloud?.slotCost ?? 1} onDone={reloadCloud} /></div>}
        {masters.map((m) => (
          <div key={m.id} className="list-item" style={{ marginTop: 12, padding: 10, flexWrap: 'wrap', rowGap: 6 }}>
            <MasterPlay a={m} />
            <div className="grow small" style={{ minWidth: 150 }}><div style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{m.meta.lufs != null ? `${String(m.meta.lufs).replace('.', ',')} LUFS · ${String(m.meta.true_peak).replace('.', ',')} dB` : 'Master'}</div>
              <div className="dim">{new Date(m.created_at).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div></div>
            <div className="row" style={{ gap: 4, marginLeft: 'auto' }}>
            <button className="icon-btn" onClick={async () => { const u = await assetUrl(m); if (u) { const b = await (await fetch(u)).blob(); await download(b, `${project?.title || 'BRD'} - master.wav`, toast) } }} aria-label="Pobierz"><Download size={18} /></button>
            {m.meta.local && !m.meta.cloud_id
              ? <button className="icon-btn" disabled={copying !== null || cloudFull} onClick={() => void saveToCloud(m)} aria-label="Zapisz kopię w chmurze">{copying === m.id ? <Loader2 size={18} className="spin" /> : <CloudUpload size={18} />}</button>
              : <span className="icon-btn" title={m.meta.local ? 'Telefon + chmura' : 'Tylko w chmurze'} aria-label="Zapisany w chmurze" style={{ color: 'var(--ok)' }}><Cloud size={18} /></span>}
            <button className="icon-btn" onClick={async () => { if (await ask({ title: m.meta.cloud_id ? 'Usunąć ten master z telefonu i z chmury?' : 'Usunąć ten master?', ok: 'Usuń', danger: true })) { try { await deleteAsset(m); reloadCloud() } catch (e) { toast(errText(e), true) } } }} aria-label="Usuń master"><Trash2 size={18} /></button>
            </div>
          </div>
        ))}
      </section>

      {prompterOpen && <Prompter api={notesApi} activeId={noteId} setActiveId={setNoteId} recState={recState} count={count} recT={recT} level={level}
        playing={!!playing} canRecord={done[0] && !!beatBuf} canPlay={!!beatBuf}
        onRecord={() => void startRec()} onStop={stopAll} onPlay={() => toggle(vocal ? 'mix' : 'beat')}
        onClose={() => setPrompterOpen(false)} />}

      <input ref={file} type="file" accept={BEAT_ACCEPT} hidden onChange={(e) => onFile(e.target.files?.[0])} />

      <Sheet open={pickOpen} onClose={() => setPickOpen(false)}>
        <div className="row" style={{ marginBottom: 12 }}><h2 className="grow" style={{ margin: 0, fontSize: 20 }}>Wybierz bit</h2>
          <button className="btn sm" onClick={() => file.current?.click()}><Upload size={16} />Wgraj</button></div>
        <div className="section-title">Katalog BRD Studio</div>
        {catalog?.map((a) => <BeatRow key={a.id} a={a} onPick={() => setBeat(a)} />)}
        <div className="section-title">Moje bity</div>
        {!allBeats?.length && <div className="empty">Nie masz własnych bitów. Wgraj plik MP3/WAV.</div>}
        {allBeats?.map((a) => <BeatRow key={a.id} a={a} onPick={() => setBeat(a)} />)}
        {BEAT_GEN && <><div className="spacer" />
        <button className="btn primary block" onClick={() => nav(`/generuj?p=${id}`)}><Sparkles size={18} />Wygeneruj nowy · 1 BRD Coin</button></>}
      </Sheet>

      <Sheet open={calOpen} onClose={() => { setCalOpen(false); setCalFirst(false) }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Kalibracja opóźnienia</h2>
        <p className="muted small" style={{ marginTop: 0 }}>Telefon zmierzy, ile trwa droga dźwięku z głośnika do mikrofonu, i wyrówna nagrania z bitem.
          Zdejmij słuchawki, podgłośnij, połóż telefon na stole i bądź cicho przez 4 sekundy.</p>
        {calFirst && !cal && <p className="small" style={{ marginTop: 0 }}><b>Zanim nagrasz pierwszy raz:</b> bez kalibracji wokal może być lekko spóźniony względem bitu. Pomiar trwa 4 sekundy i zostaje zapamiętany.</p>}
        {cal && <p className="small">Zapisane: <b>{Math.round(cal * 1000)} ms</b></p>}
        <button className="btn primary block" disabled={calBusy} onClick={runCal}>{calBusy ? <><Loader2 size={18} className="spin" />Słucham kliknięć…</> : 'Zmierz'}</button>
        {cal && <button className="btn ghost block" onClick={() => { clearCalibration(); setCal(null) }}>Wróć do automatycznego</button>}
        {calFirst && <button className="btn ghost block" disabled={calBusy} onClick={() => { setCalOpen(false); setCalFirst(false); void startRec(true) }}>{cal ? 'Nagrywaj' : 'Pomiń i nagrywaj'}</button>}
        <p className="small dim" style={{ marginBottom: 0 }}>Słuchawki Bluetooth mają duże, zmienne opóźnienie – do nagrywania lepsze są przewodowe. Przesunięcie możesz też poprawić suwakiem w miksie.</p>
      </Sheet>

      <Sheet open={menuOpen} onClose={() => setMenuOpen(false)}>
        <button className="btn block" onClick={async () => { const t = prompt('Nazwa numeru', project?.title); if (t?.trim()) await updateProject(id, { title: t.trim().slice(0, 120) }); setMenuOpen(false) }}><Pencil size={18} />Zmień nazwę</button>
        <div className="spacer" />
        <button className="btn block danger" onClick={async () => { if (await ask({ title: 'Usunąć projekt razem z nagraniami?', text: 'Nagrań, miksów i masterów z tego projektu nie da się odzyskać.', ok: 'Usuń projekt', danger: true })) { await deleteProject(id); nav('/', { replace: true }) } }}><Trash2 size={18} />Usuń projekt</button>
      </Sheet>
    </div>
  )
}

function MasterPlay({ a }: { a: Asset }) {
  const [audio] = useState(() => new Audio())
  const [on, setOn] = useState(false)
  useEffect(() => () => audio.pause(), [audio])
  return (
    <button className="icon-btn play" aria-label={on ? 'Pauza' : 'Odtwórz master'} onClick={async () => {
      if (on) { audio.pause(); setOn(false); return }
      if (!audio.src) { const u = await assetUrl(a); if (!u) return; audio.src = u }
      audio.onended = () => setOn(false); await audio.play(); setOn(true)
    }}>{on ? <Pause size={20} /> : <Play size={20} style={{ marginLeft: 2 }} />}</button>
  )
}
