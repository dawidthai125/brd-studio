import { Capacitor } from '@capacitor/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Check, Headphones, Pause, Play, Upload, Sparkles, Trash2, Star, Download, Wand2, Loader2, MoreHorizontal, Undo2, SkipBack, Lock, Pencil, Music2, Disc3, Cloud, CloudUpload, Smartphone, Film, Share2 } from 'lucide-react'
import { getProject, updateProject, deleteProject, listAssets, listCatalog, setProjectBeat, uploadAsset, deleteAsset, assetUrl, limitError, cloudCopy, getCloudLimits, BEAT_GEN, type Asset,
  listTracks, createTrack, updateTrack, deleteTrack, updateAssetMeta, saveTakeChoice, getTakeChoices, getTrialStatus, trialClaim, getMasterWeek, masterUse, canExport, changed, getSubscription, MAIN_TRACK, type Track, type TrackRole } from '../lib/api'
import { useNotes, LyricsCard, Prompter, BuySlot, countdownSecs, setCountdownSecs, openLyricsOnRec, setOpenLyricsOnRec } from '../components/Lyrics'
import { Player, Recorder, claimHtmlAudio, releaseHtmlAudio, stopHtmlAudio, removeBleedOn, setRemoveBleed, calibrateLatency, calibratedLatency, calibrationCode, calibrationUncertain, clearCalibration, loadBuffer, withTimeout, LOAD_TIMEOUT_MS, vocalAfterChain, DUCK_DB, peaks, renderMix, toWav, fmtTime, defaultMix, bakeVocal, type MixSettings, type MixExtra } from '../lib/audio'
import { compose, estimateBpm, sungRatio, autoStyle, harmonize, STYLES, STYLE_NAMES, type Piece } from '../lib/tracks'
import { TrackChips, TrackMixer, FragmentPanel, StylePanel, type Fragment } from '../components/Tracks'
import { master as runMaster } from '../lib/master'
import { vocalEq } from '../lib/spectrum'
import { neededVocalGain, tooQuiet, VOCAL_GAIN_MAX, mono, fitPeak } from '../lib/levels'
import { saveFile, saveToDevice } from '../lib/save'
import { exportProject } from '../lib/backup'
import { toMp3 } from '../lib/mp3'
import { reviewMoment } from '../lib/review'
import { ClipSheet } from '../components/Clip'
import { denoise } from '../lib/denoise'
import { mixDoneKey, STAGES, stageClass, stagesDone } from '../lib/stage'
import { planPath, useFree } from '../components/free'
import { brdTune, estimateKey, keyId, keyName, parseKey, NOTES, type Key } from '../lib/tune'
import { Sheet, Switch, TopBar, Wave, useData, useToast, errText, ask, askText, OfflineBanner } from '../components/ui'
import { BeatRow, beatName, beatInfo, pickAndUploadBeat, BEAT_ACCEPT } from './Beats'

const mixKey = (id: string) => `brd-mix-${id}`
const mainKey = (id: string) => `brd-main-take-${id}`

// `warn`: ostrzeżenie o treści pliku, w tym samym komunikacie co wynik zapisu (drugi komunikat zastąpiłby pierwszy).
async function download(blob: Blob, name: string, toast: (t: string, err?: boolean) => void, warn = '') {
  try {
    const r = await saveFile(blob, name)
    if (r === 'downloaded') toast(['Plik zapisany w Pobranych', warn].filter(Boolean).join('. '), !!warn)
    else if (r === 'shared' && warn) toast(warn, true)
  } catch (e) { toast(`Nie udało się zapisać pliku: ${errText(e)}`, true) }
}

// Kolejny numer podejścia: po usunięciu któregoś nie powtarzaj istniejącej nazwy.
const nextTakeNo = (takes: Asset[]) =>
  Math.max(takes.length, ...takes.map((t) => Number(/(\d+)$/.exec(String(t.meta.name ?? ''))?.[1] ?? 0))) + 1

const CAL_HINT = 'brd-kalibracja-propozycja'
const BEAT_RETRY_MS = [2000, 4000, 8000, 15000, 30000, 60000]

export default function Studio() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const free = useFree() // darmowy utwór: nagranie i miks bez karty, reszta w planie
  const [project] = useData(() => getProject(id), [id])
  const [assets] = useData(() => listAssets({ projectId: id }), [id])
  const [allBeats] = useData(() => listAssets({ kind: 'beat' }))
  const [catalog] = useData(() => listCatalog())

  const beat = useMemo(() => (project?.catalog_beat_id ? catalog?.find((a) => a.id === project.catalog_beat_id) : allBeats?.find((a) => a.id === project?.beat_asset_id)) ?? null, [allBeats, catalog, project])
  // ścieżki wokalu: główna (zawsze) + dodatkowe z bazy; nagranie należy do ścieżki meta.track
  const allTakes = useMemo(() => assets?.filter((a) => a.kind === 'take') ?? [], [assets])
  const [tracksData, reloadTracks] = useData(() => listTracks(id), [id])
  const [trackEdits, setTrackEdits] = useState<Record<string, Partial<Track>>>({})
  const tracks = useMemo(() => (tracksData ?? []).map((t) => ({ ...t, ...trackEdits[t.id] })), [tracksData, trackEdits])
  const [curTrack, setCurTrack] = useState<string>(MAIN_TRACK)
  // Świeżo dodana ścieżka nie jest jeszcze na liście (reloadTracks trwa) – nie cofaj wtedy wyboru na główny wokal.
  const newTrack = useRef<string | null>(null)
  useEffect(() => {
    if (curTrack === MAIN_TRACK || !tracksData) return
    if (tracksData.some((t) => t.id === curTrack)) { if (newTrack.current === curTrack) newTrack.current = null; return }
    if (newTrack.current !== curTrack) setCurTrack(MAIN_TRACK)
  }, [tracksData, curTrack])
  const takesOf = (tid: string) => allTakes.filter((t) => String(t.meta.track ?? MAIN_TRACK) === tid)
  const takes = useMemo(() => allTakes.filter((t) => String(t.meta.track ?? MAIN_TRACK) === MAIN_TRACK), [allTakes])
  const masters = useMemo(() => assets?.filter((a) => a.kind === 'master') ?? [], [assets])
  const [mainId, setMainId] = useState<string | null>(() => localStorage.getItem(mainKey(id)))
  // pełne podejście = baza ścieżki; dogrywki (meta.punch) nakładają się na nią w swoich fragmentach
  const fullOf = (list: Asset[]) => list.filter((t) => !t.meta.punch)
  const punchesOf = (list: Asset[]) => list.filter((t) => t.meta.punch && t.meta.active !== false).sort((a, b) => a.created_at.localeCompare(b.created_at))
  const mainTake = fullOf(takes).find((t) => t.id === mainId) ?? fullOf(takes)[0] ?? null
  const mainPunches = punchesOf(takes)
  const mainSig = [mainTake?.id ?? '', ...mainPunches.map((p) => p.id)].join('+')
  const mainTakeId = useRef<string | null>(null)
  mainTakeId.current = mainTake?.id ?? null
  const baseKey = (tid: string) => `brd-track-base-${tid}`
  const [baseTick, setBaseTick] = useState(0)
  // Wybór podejścia: od razu na ekranie i w localStorage, a trwale w pliku (localStorage ginie przy nagłym zamknięciu aplikacji).
  const chosen = useRef(new Set<string>())
  const rememberBase = (tid: string, takeId: string, persist = true) => {
    localStorage.setItem(tid === MAIN_TRACK ? mainKey(id) : baseKey(tid), takeId)
    const show = () => { if (tid === MAIN_TRACK) setMainId(takeId); else setBaseTick((x) => x + 1) }
    if (!persist) { show(); return }
    // najpierw zlecenie zapisu pliku, dopiero potem przerysowanie ekranu (na słabszym telefonie trwa dziesiątki ms)
    chosen.current.add(tid); void saveTakeChoice(id, tid, takeId); setTimeout(show, 0)
  }
  useEffect(() => {
    let on = true
    chosen.current.clear()
    void getTakeChoices(id).then((c) => { if (on) for (const [tid, takeId] of Object.entries(c)) if (!chosen.current.has(tid)) rememberBase(tid, takeId, false) })
    return () => { on = false }
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  const trackBase = (tid: string) => { void baseTick; const f = fullOf(takesOf(tid)); return f.find((t) => t.id === localStorage.getItem(baseKey(tid))) ?? f[0] ?? null }
  const trackSig = (tid: string) => [trackBase(tid)?.id ?? '', ...punchesOf(takesOf(tid)).map((p) => p.id)].join('+')

  // bufory audio
  const [beatBuf, setBeatBuf] = useState<AudioBuffer | null>(null)
  const [vocBuf, setVocBuf] = useState<AudioBuffer | null>(null)
  // Bit: podpisany adres + pobranie z limitem czasu. Błąd = komunikat i „Spróbuj ponownie” (nie wieczne „Wczytuję bit…”).
  const [beatErr, setBeatErr] = useState(false)
  const [beatTry, setBeatTry] = useState(0)
  const beatAuto = useRef({ id: '', n: 0 }) // samoczynne próby z rzędu dla tego bitu; 0 = pierwsza albo ręczna
  useEffect(() => {
    let live = true
    setBeatBuf(null); setBeatErr(false)
    if (beatAuto.current.id !== (beat?.id ?? '')) beatAuto.current = { id: beat?.id ?? '', n: 0 }
    if (beat) withTimeout(assetUrl(beat), LOAD_TIMEOUT_MS)
      .then((u) => { if (!u) throw new Error('brak adresu bitu'); return loadBuffer(u) })
      .then((b) => { if (live) setBeatBuf(b) })
      .catch(() => { if (live) { setBeatErr(true); if (!beatAuto.current.n) toast('Nie udało się wczytać bitu. Sprawdź internet i spróbuj ponownie.', true) } })
    return () => { live = false }
  }, [beat?.id, beatTry]) // eslint-disable-line react-hooks/exhaustive-deps
  // Bit wczytuje się sam po powrocie internetu. Zdarzenie „online” bywa za wczesne (sieć jeszcze nie działa)
  // albo przychodzi w trakcie wiszącej próby, więc są też próby co jakiś czas, coraz rzadziej i bez komunikatu.
  useEffect(() => {
    if (!beatErr) return
    const again = () => { beatAuto.current.n++; setBeatTry((x) => x + 1) }
    const online = () => { beatAuto.current.n = 0; again() }
    const visible = () => { if (!document.hidden && navigator.onLine) again() }
    // n liczy też próbę zaraz po „online”, więc po niej (n = 1) obowiązuje pierwszy odstęp
    const t = setTimeout(visible, BEAT_RETRY_MS[Math.min(Math.max(beatAuto.current.n - 1, 0), BEAT_RETRY_MS.length - 1)])
    window.addEventListener('online', online); document.addEventListener('visibilitychange', visible)
    return () => { clearTimeout(t); window.removeEventListener('online', online); document.removeEventListener('visibilitychange', visible) }
  }, [beatErr, beatTry])
  // Bufory nagrań w użyciu (baza + dogrywki każdej ścieżki); niepotrzebne są zwalniane z pamięci.
  const bufCache = useRef(new Map<string, AudioBuffer>())
  const [bufTick, setBufTick] = useState(0)
  const activeTracks = tracks.filter((t) => !t.muted)
  const needIds = [...mainSig.split('+'), ...activeTracks.flatMap((t) => trackSig(t.id).split('+'))].filter(Boolean)
  const needSig = needIds.join(',')
  useEffect(() => {
    let live = true
    const m = bufCache.current
    for (const k of [...m.keys()]) if (!needIds.includes(k)) m.delete(k)
    const missing = allTakes.filter((t) => needIds.includes(t.id) && !m.has(t.id))
    if (!missing.length) { setBufTick((x) => x + 1); return }
    Promise.all(missing.map((t) => assetUrl(t).then((u) => (u ? loadBuffer(u, false) : null)).then((b) => { if (b) m.set(t.id, b) }).catch(() => {})))
      .then(() => {
        if (!live) return
        setBufTick((x) => x + 1)
        if (missing.some((t) => !m.has(t.id))) toast('Nie udało się wczytać nagrania wokalu. Otwórz projekt ponownie.', true)
      })
    return () => { live = false }
  }, [needSig, allTakes.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const piece = (t: Asset): Piece => ({ buf: bufCache.current.get(t.id)!, at: Number(t.meta.at ?? 0), latency: Number(t.meta.latency ?? 0), range: t.meta.punch as Piece['range'] })
  const composeTrack = (base: Asset | null, punches: Asset[]) => {
    const all = [base, ...punches].filter(Boolean) as Asset[]
    if (!all.length || !all.every((t) => bufCache.current.has(t.id))) return null
    return compose(base ? piece(base) : null, punches.map(piece), bufCache.current.get(all[0].id)!.sampleRate)
  }
  // główny wokal złożony z podejścia i dogrywek (opóźnienie sprzętu już odjęte)
  const [mainComp, setMainComp] = useState<{ sig: string; buf: AudioBuffer } | null>(null)
  useEffect(() => {
    if (!mainSig.replace(/\+/g, '')) { setMainComp(null); return }
    const b = composeTrack(mainTake, mainPunches)
    if (b) setMainComp({ sig: mainSig, buf: b })
  }, [mainSig, bufTick]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setVocBuf(mainComp?.sig === mainSig ? mainComp.buf : null) }, [mainComp, mainSig])
  const beatPeaks = useMemo(() => (beatBuf ? peaks(beatBuf, 72) : null), [beatBuf])

  // miks
  const [mix, setMix] = useState<MixSettings>(() => ({ ...defaultMix, ...JSON.parse(localStorage.getItem(mixKey(id)) || '{}') }))
  useEffect(() => localStorage.setItem(mixKey(id), JSON.stringify(mix)), [id, mix])
  // Cofnij w miksie: pamiętamy poprzednie wartości tylko tych pól, które ktoś ruszył ręcznie. Automatyczne zmiany (balans, styl Auto)
  // nie trafiają na listę. Przeciąganie suwaka to jeden krok.
  type UndoStep = { key: string; at: number; mix?: Partial<MixSettings>; manualOf?: string; track?: { id: string; patch: Partial<Track> } }
  const undoList = useRef<UndoStep[]>([])
  const [undoCount, setUndoCount] = useState(0)
  const remember = (step: Omit<UndoStep, 'at'>) => {
    const l = undoList.current, last = l[l.length - 1], at = performance.now()
    if (last && last.key === step.key && at - last.at < 800) { last.at = at; return }
    l.push({ ...step, at }); if (l.length > 50) l.shift()
    setUndoCount(l.length)
  }
  const pickMix = (keys: (keyof MixSettings)[]) => Object.fromEntries(keys.map((k) => [k, mix[k]])) as Partial<MixSettings>
  const editMix = (next: MixSettings, manualOf?: string) => {
    const keys = (Object.keys(next) as (keyof MixSettings)[]).filter((k) => next[k] !== mix[k])
    if (!keys.length) return
    // zmiana stylu pociąga za sobą efekty (także te dobierane przez Auto chwilę później)
    remember({ key: keys.join(), mix: pickMix(keys.includes('style') ? ['style', 'reverb', 'delay', 'delayDiv', 'double', 'harmony'] : keys), manualOf })
    setMix(next)
  }
  // tempo bitu: z opisu projektu albo z analizy (delay do tempa)
  const [bpmEst, setBpmEst] = useState<number | null>(null)
  useEffect(() => { setBpmEst(null); if (beatBuf && !project?.bpm) setBpmEst(estimateBpm(beatBuf)) }, [beatBuf, project?.bpm])
  const bpm = project?.bpm ? Number(project.bpm) : bpmEst
  const vocalMix = { ...mix, bpm }
  // Ostatni komunikat po zapisie nagrania – auto-balans dokleja się do niego zamiast go zasłonić (np. ostrzeżenie o przesterze).
  const lastSaveMsg = useRef<{ msg: string; at: number } | null>(null)
  // Głośność wokalu należy do podejścia, a mix.vocalGain jest jeden na projekt: przy zmianie głównego podejścia zapamiętaj
  // ją dla poprzedniego i oddaj zapamiętaną dla nowego. Bez zapisu (albo po zmianie Wygładzenia / ściszania) policzy ją auto-balans.
  const autoKey = (tid: string) => mixKey(id) + '-auto-' + tid
  // Suwak Wokal ruszony ręcznie = nie przeliczaj go sam przy przełączaniu Wygładzenia / ściszania bitu.
  const manualKey = (tid: string) => mixKey(id) + '-manual-' + tid
  useEffect(() => {
    const tid = mainTake?.id
    if (!tid) return
    const ownerKey = mixKey(id) + '-gain-take', gainKey = (t: string) => mixKey(id) + '-gain-' + t
    const owner = localStorage.getItem(ownerKey)
    if (owner === tid) return
    localStorage.setItem(ownerKey, tid)
    if (!owner) return // projekt sprzed tej zmiany: obecna głośność zostaje przy obecnym podejściu
    const sig = `${mix.polish}|${mix.duck}`
    localStorage.setItem(gainKey(owner), JSON.stringify({ g: mix.vocalGain, sig }))
    // cofanie nie może przenieść głośności z poprzedniego podejścia na to
    undoList.current = undoList.current.flatMap((u) => {
      if (!u.mix || !('vocalGain' in u.mix)) return [u]
      const { vocalGain: _, ...rest } = u.mix
      return Object.keys(rest).length ? [{ ...u, mix: rest }] : []
    })
    setUndoCount(undoList.current.length)
    const manual = !!localStorage.getItem(manualKey(tid))
    const saved = JSON.parse(localStorage.getItem(gainKey(tid)) ?? 'null') as { g: number; sig: string } | null
    if (saved && (manual || (localStorage.getItem(autoKey(tid)) && saved.sig === sig))) setMix((m) => ({ ...m, vocalGain: saved.g }))
    else if (!manual) localStorage.removeItem(autoKey(tid))
  }, [mainTake?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // Auto-balans: przy pierwszym użyciu podejścia ustaw wokal ~3 dB nad bitem (suwak dalej do ręcznej korekty).
  useEffect(() => {
    if (!vocBuf || !beatBuf || !mainTake || mainComp?.sig !== mainSig) return // bufor jeszcze z poprzedniego podejścia
    const k = autoKey(mainTake.id)
    if (localStorage.getItem(k)) return
    localStorage.setItem(k, '1')
    const chs = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i))
    const tid = mainTake.id
    void vocalAfterChain(vocBuf, mix.polish).then((v) => {
    if (tid !== mainTakeId.current) { localStorage.removeItem(k); return } // niepoliczone – wróci przy następnym wyborze
    // mierzone po „Wygładzeniu” (kompresor działa różnie zależnie od głosu – stała poprawka nie wystarczała)
    // przy duckingu bit pod wokalem jest ciszej – cel +3 dB liczony względem ściszonego bitu
    const beatUnderVocal = mix.beatGain * (mix.duck ? Math.pow(10, DUCK_DB / 20) : 1)
    const need = neededVocalGain(v, mono(chs(beatBuf)), vocBuf.sampleRate, beatUnderVocal, beatBuf.sampleRate)
    if (need == null) return
    const g = Math.round(Math.min(VOCAL_GAIN_MAX, Math.max(0.3, need)) * 100) / 100
    const quiet = tooQuiet(need)
    const changed = Math.abs(g - mix.vocalGain) >= 0.05
    if (changed) setMix((m) => ({ ...m, vocalGain: g }))
    const note = quiet ? 'Wokal trafił do miksu, ale jest cichy i nawet na maksymalnym suwaku będzie pod bitem. Nagraj bliżej mikrofonu.'
      : changed ? 'Wyrównałem głośność wokalu do bitu.' : ''
    if (!note) return
    const prev = lastSaveMsg.current && performance.now() - lastSaveMsg.current.at < 5000 ? lastSaveMsg.current.msg : ''
    lastSaveMsg.current = null
    toast(prev ? `${prev} ${note}` : note, quiet)
    }).catch(() => {})
  }, [vocBuf, beatBuf, mainTake?.id, mix.polish, mix.duck]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggleAuto = (patch: Partial<MixSettings>) => {
    if (mainTake && !localStorage.getItem(manualKey(mainTake.id))) localStorage.removeItem(autoKey(mainTake.id))
    // głośność wokalu przeliczy się po tym sama, więc cofnięcie przywraca ją razem z przełącznikiem
    remember({ key: Object.keys(patch).join(), mix: pickMix([...(Object.keys(patch) as (keyof MixSettings)[]), 'vocalGain']) })
    setMix((m) => ({ ...m, ...patch }))
  }

  // „Odszum wokal”: przed BRD TUNE i Wygładzeniem, żeby szum nie był strojony ani podbijany.
  const [clean, setClean] = useState<{ sig: string; buf: AudioBuffer } | null>(null)
  const [cleanP, setCleanP] = useState(0)
  const cleanTag = mix.denoise ? `dn${mix.denoiseAmt}` : ''
  const cleanSig = `${mainSig}|${cleanTag}`
  const cleanReady = clean?.sig === cleanSig
  useEffect(() => {
    if (!mix.denoise || !vocBuf || mainComp?.sig !== mainSig || cleanReady) return
    let live = true
    setCleanP(0)
    denoise(vocBuf, mix.denoiseAmt, (p) => { if (live) setCleanP(p) }).then((buf) => { if (live) setClean({ sig: cleanSig, buf }) })
      .catch(() => { if (live) { setMix((m) => ({ ...m, denoise: false })); toast('Odszumianie nie zadziałało na tym telefonie. Wokal zostaje bez zmian.', true) } })
    return () => { live = false }
  }, [mix.denoise, vocBuf, cleanSig]) // eslint-disable-line react-hooks/exhaustive-deps
  const cleaning = mix.denoise && !!vocBuf && !cleanReady
  const voiceBuf = mix.denoise ? (cleanReady ? clean!.buf : null) : vocBuf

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
  const tuneSig = `${cleanSig}|${tuneKey ? keyId(tuneKey) : 'chr'}|${mix.tuneSpeed}`
  const tuneReady = !mix.tune || (mix.tuneKey === 'auto' && !beatKey) ? false : tuned?.sig === tuneSig
  useEffect(() => {
    if (!mix.tune || !voiceBuf || (mix.tuneKey === 'auto' && !beatKey) || tuned?.sig === tuneSig) return
    let live = true
    brdTune(voiceBuf, tuneKey, mix.tuneSpeed).then((buf) => { if (live) setTuned({ sig: tuneSig, buf }) }).catch(() => toast('BRD TUNE nie zadziałał na tym nagraniu', true))
    return () => { live = false }
  }, [mix.tune, voiceBuf, tuneSig, beatKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const tuning = mix.tune && !!voiceBuf && !tuneReady
  const vocal = mix.tune ? (tuneReady ? tuned!.buf : null) : voiceBuf
  const eq = useMemo(() => (mix.polish && vocal ? vocalEq(vocal) : null), [vocal, mix.polish])

  // Dodatkowe ścieżki: złożone, (BRD TUNE), po „Wygładzeniu” – jako gotowe bufory (lekkie przy odtwarzaniu).
  const procCache = useRef(new Map<string, AudioBuffer>())
  const [procTick, setProcTick] = useState(0)
  const [prepping, setPrepping] = useState(false)
  const fxSig = `${mix.polish}|${cleanTag}|${mix.tune ? (tuneKey ? keyId(tuneKey) : 'chr') + mix.tuneSpeed : 'off'}`
  const procKey = (tid: string) => `${trackSig(tid)}|${fxSig}`
  const harmKey = mix.harmony > 0 && vocal ? `h|${mainSig}|${fxSig}|${(tuneKey ?? beatKey?.key) ? keyId((tuneKey ?? beatKey!.key)!) : '-'}` : ''
  const procSig = [...activeTracks.map((t) => `${t.id}:${procKey(t.id)}`), harmKey, bufTick].join(',')
  useEffect(() => {
    let live = true
    const want = new Map<string, () => Promise<AudioBuffer | null>>()
    for (const t of activeTracks) {
      const k = procKey(t.id)
      if (!trackSig(t.id).replace(/\+/g, '')) continue
      want.set(k, async () => {
        let b = composeTrack(trackBase(t.id), punchesOf(takesOf(t.id)))
        if (!b) return null
        if (mix.denoise) b = await denoise(b, mix.denoiseAmt)
        if (mix.tune) b = await brdTune(b, tuneKey, mix.tuneSpeed)
        return bakeVocal(b, mix.polish)
      })
    }
    if (harmKey) want.set(harmKey, async () => bakeVocal(await harmonize(vocal!, tuneKey ?? beatKey?.key ?? null), mix.polish))
    for (const k of [...procCache.current.keys()]) if (!want.has(k)) procCache.current.delete(k)
    const todo = [...want.entries()].filter(([k]) => !procCache.current.has(k))
    if (!todo.length) { setPrepping(false); return }
    setPrepping(true)
    void (async () => {
      for (const [k, fn] of todo) {
        try { const b = await fn(); if (!live) return; if (b) procCache.current.set(k, b) } catch { /* ścieżka bez dźwięku */ }
        await new Promise((r) => setTimeout(r, 0))
      }
      if (live) { setPrepping(false); setProcTick((x) => x + 1) }
    })()
    return () => { live = false }
  }, [procSig]) // eslint-disable-line react-hooks/exhaustive-deps
  const SEND: Record<string, number> = { double: 0.8, adlib: 1.3, harmony: 1.4, other: 1 }
  const extras: MixExtra[] = useMemo(() => {
    void procTick
    const out: MixExtra[] = []
    for (const t of activeTracks) { const b = procCache.current.get(procKey(t.id)); if (b) out.push({ buf: b, gain: t.gain, pan: t.pan, send: SEND[t.role] ?? 1 }) }
    const h = harmKey ? procCache.current.get(harmKey) : null
    if (h) { out.push({ buf: h, gain: mix.harmony * 1.1, pan: -0.45, send: 1.4 }); out.push({ buf: h, gain: mix.harmony * 0.9, pan: 0.45, send: 1.4, delay: 0.012 }) }
    return out
  }, [procTick, procSig, tracks, mix.harmony]) // eslint-disable-line react-hooks/exhaustive-deps
  // Liczone razem z `extras`: bufor trafia do procCache chwilę przed odświeżeniem listy i sprawdzanie samego cache
  // przy gwiazdce w trakcie odsłuchu potrafiło puścić miks bez harmonii (S23, 1 na 20 przełączeń).
  const extrasReady = useMemo(() => activeTracks.every((t) => !trackSig(t.id).replace(/\+/g, '') || procCache.current.has(procKey(t.id))) && (!harmKey || procCache.current.has(harmKey)),
    [procTick, procSig, tracks, mix.harmony]) // eslint-disable-line react-hooks/exhaustive-deps

  // Styl „Auto”: z głosu (śpiew czy rap) i tempa bitu dobiera pogłos, delay, dubel i harmonie – raz na podejście.
  const [autoInfo, setAutoInfo] = useState<string | null>(null)
  // Powrót na „Auto” z ręcznego stylu ma znów ustawić suwaki Auto (inaczej napis „Auto: Trap” przy wartościach innego stylu).
  const prevStyle = useRef(mix.style)
  const forceAuto = useRef(false)
  useEffect(() => {
    if (mix.style === 'auto' && prevStyle.current !== 'auto') forceAuto.current = true
    prevStyle.current = mix.style
    if (mix.style !== 'auto' || !vocBuf || !mainTake) { setAutoInfo(null); return }
    let live = true
    void sungRatio(vocBuf).then((sung) => {
      if (!live) return
      const st = autoStyle(sung, bpm)
      setAutoInfo(`Auto: ${STYLE_NAMES[st]} – ${sung >= 0.45 ? 'wykryłem śpiew' : 'wykryłem rap'}${bpm ? `, ${Math.round(bpm)} BPM` : ''}.`)
      const k = mixKey(id) + '-style-' + mainTake.id
      if (localStorage.getItem(k) && !forceAuto.current) return
      forceAuto.current = false
      localStorage.setItem(k, '1')
      setMix((m) => (m.style === 'auto' ? { ...m, ...STYLES[st] } : m))
    }).catch(() => {})
    return () => { live = false }
  }, [mix.style, vocBuf, mainTake?.id, bpm]) // eslint-disable-line react-hooks/exhaustive-deps

  // odtwarzanie
  const player = useRef(new Player())
  const starting = useRef(false) // trwa otwieranie mikrofonu (stan nagrywania jeszcze 'idle')
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [playing, setPlaying] = useState<string | null>(null) // 'beat' | 'mix' | 'take:ID'
  const [pos, setPos] = useState(0)
  const cursor = useRef(0) // miejsce w utworze, od którego ruszy bit albo miks
  const takeEnd = useRef<number | null>(null) // odsłuch podejścia: koniec nagrania (bit nie gra dalej sam)
  const takeTry = useRef(0)
  const [takeLoading, setTakeLoading] = useState<string | null>(null)
  useEffect(() => {
    player.current.onEnd = () => { if (takeEnd.current == null) cursor.current = 0; takeEnd.current = null; setPlaying(null); setPos(cursor.current) }
    let raf = 0
    const tick = () => {
      if (player.current.playing) {
        const p = player.current.position()
        if (takeEnd.current != null && p >= takeEnd.current) { player.current.stop(); player.current.onEnd?.() } else if (takeEnd.current == null) { cursor.current = p; setPos(p) }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { takeTry.current++; cancelAnimationFrame(raf); player.current.stop() }
  }, [])
  const [looping, setLooping] = useState(false)
  const beatDur = beatBuf?.duration ?? 0
  const songDur = beatDur || vocal?.duration || 0
  const toggle = (what: 'beat' | 'mix') => {
    if (recState !== 'idle' || starting.current) return // w trakcie nagrywania bit już gra – drugi odsłuch nałożyłby się na niego
    const same = playing === what
    stopPlay()
    if (!same) playFrom(what, cursor.current)
  }
  const stopPlay = () => { takeTry.current++; takeEnd.current = null; setTakeLoading(null); player.current.stop(); setPlaying(null); setLooping(false) }
  const playFrom = (what: 'beat' | 'mix', from: number) => {
    const at = from < songDur - 0.5 ? Math.max(0, from) : 0
    cursor.current = at; setPos(at)
    player.current.play(beatBuf, what === 'mix' ? vocal : null, vocalMix, at, what === 'mix' ? extras : []); setPlaying(what)
  }
  // Dotknięcie fali: w trakcie grania przeskok, na stopie ustawienie miejsca, od którego ruszy odsłuch.
  const seekTo = (p: number) => {
    if (recState !== 'idle' || starting.current || !songDur) return
    const at = p * songDur, was = looping ? null : playing
    if (was === 'beat' || was === 'mix') { playFrom(was, at); return }
    if (playing) stopPlay()
    cursor.current = Math.min(at, songDur - 0.5); setPos(cursor.current)
  }
  // Odsłuch jednego podejścia albo dogrywki na bicie: surowe nagranie, bez pogłosu i innych efektów.
  const playTake = async (t: Asset) => {
    if (recState !== 'idle' || starting.current) return
    const key = `take:${t.id}`, same = playing === key || takeLoading === t.id
    stopPlay(); setPos(cursor.current)
    if (same) return
    const n = takeTry.current
    setTakeLoading(t.id)
    try {
      let buf = bufCache.current.get(t.id)
      if (!buf) { const u = await assetUrl(t); if (!u) throw new Error('brak pliku'); buf = await loadBuffer(u, false) }
      if (n !== takeTry.current) return
      const pc: Piece = { buf, at: Number(t.meta.at ?? 0), latency: Number(t.meta.latency ?? 0), range: t.meta.punch as Piece['range'] }
      const v = pc.range ? compose(null, [pc], buf.sampleRate) : compose(pc, [], buf.sampleRate)
      if (!v) throw new Error('puste nagranie')
      const from = Math.max(0, pc.range ? pc.range.from - 1 : pc.at)
      player.current.play(beatBuf, v, { ...vocalMix, reverb: 0, delay: 0, double: 0 }, from)
      takeEnd.current = v.duration + 0.3 + Math.max(0, mix.vocalOffset); setPlaying(key)
    } catch { if (n === takeTry.current) toast('Nie udało się wczytać tego nagrania.', true) } finally { if (n === takeTry.current) setTakeLoading(null) }
  }
  // fragment utworu: pętla do ćwiczenia/odsłuchu i dogrywka (punch-in)
  const [frag, setFrag] = useState<Fragment>(() => ({ from: 0, to: 8, punch: false, ...JSON.parse(localStorage.getItem(`brd-frag-${id}`) || '{}') }))
  useEffect(() => localStorage.setItem(`brd-frag-${id}`, JSON.stringify(frag)), [id, frag])
  useEffect(() => { if (beatDur && frag.to > beatDur) setFrag((f) => ({ ...f, from: Math.min(f.from, Math.max(0, beatDur - 1)), to: beatDur })) }, [beatDur]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggleLoop = async () => {
    if (recState !== 'idle' || starting.current) return
    const was = looping
    stopPlay()
    if (was) return
    const n = takeTry.current
    try {
      const buf = await renderMix(beatBuf, vocal, vocalMix, vocal ? extras : [], { from: frag.from, to: frag.to })
      if (n !== takeTry.current) return
      player.current.playLoop(buf, frag.from); setPlaying('mix'); setLooping(true)
    } catch (e) { toast(errText(e), true) }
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
  useEffect(() => () => { if (countTimer.current) clearInterval(countTimer.current); countTimer.current = null }, [])
  const [bleedOn, setBleedOn] = useState(removeBleedOn)
  const PREROLL = 2
  const recFrom = useRef(0)
  const recPunch = useRef<{ from: number; to: number } | null>(null)
  const recTrack = useRef<string>(MAIN_TRACK)
  const [hearMain, setHearMain] = useState(() => localStorage.getItem('brd-hear-main') !== 'off')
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
  useEffect(() => () => { rec.current?.close(); rec.current = null; stopHtmlAudio() }, [])

  const startRec = async (skipCalHint = false) => {
    // Pierwsze nagranie bez kalibracji: zaproponuj pomiar (bez niej wokal bywa kilkadziesiąt ms za bitem).
    if (!skipCalHint && !cal && !localStorage.getItem(CAL_HINT)) { localStorage.setItem(CAL_HINT, '1'); setCalFirst(true); setCalOpen(true); return }
    // Podwójne stuknięcie w czasie otwierania mikrofonu dawało dwa nagrywania naraz, czyli dwa bity jednocześnie.
    if (recState !== 'idle' || starting.current || rec.current) return
    // Bit jeszcze się wczytuje (zaraz po wejściu do projektu): nagranie poszłoby bez bitu.
    if (!beatBuf) return
    starting.current = true
    stopPlay(); stopHtmlAudio()
    if (lyricsOnRec) setPrompterOpen(true)
    // mikrofon otwierany przed odliczaniem – pytanie o zgodę nie przerywa odliczania
    const r = new Recorder()
    try { await r.open() }
    catch { starting.current = false; toast('Brak dostępu do mikrofonu. Zezwól w ustawieniach telefonu.', true); r.close(); return }
    starting.current = false
    // wyjście ze Studia w trakcie otwierania mikrofonu: nic nie może zacząć grać w tle
    if (!mounted.current) { r.close(); return }
    rec.current = r
    // dogrywka: start 2 s przed fragmentem; przy dodatkowej ścieżce słychać główny wokal (najlepiej w słuchawkach)
    const punch = frag.punch ? { from: frag.from, to: frag.to } : null
    const from = punch ? Math.max(0, punch.from - PREROLL) : 0
    const cue = vocal && (curTrack !== MAIN_TRACK ? hearMain : !!punch)
      ? { buf: vocal, offset: mix.vocalOffset, until: curTrack !== MAIN_TRACK ? 1e9 : punch!.from, gain: Math.min(1, mix.vocalGain * 0.8) } : undefined
    recFrom.current = from; recPunch.current = punch; recTrack.current = curTrack
    const begin = () => {
      if (!mounted.current || rec.current !== r) return
      try { r.start(beatBuf, mix.beatGain, from, cue); setRecState('on') }
      catch { toast('Nie udało się zacząć nagrywania.', true); rec.current?.close(); rec.current = null; setRecState('idle') }
    }
    const n = countdownSecs()
    if (n <= 0) { begin(); return }
    let left = n
    setRecState('count'); setCount(left)
    // Odliczanie wyłącza zawsze SWÓJ licznik (wcześniej mógł zostać osierocony i co sekundę puszczać kolejny bit).
    if (countTimer.current) clearInterval(countTimer.current)
    const timer = window.setInterval(() => {
      left -= 1
      if (left > 0) { setCount(left); return }
      clearInterval(timer)
      if (countTimer.current === timer) countTimer.current = null
      setCount(0); begin()
    }, 1000)
    countTimer.current = timer
  }
  // dogrywka kończy się sama pół sekundy po końcu fragmentu; każde nagranie najpóźniej razem z końcem bitu
  useEffect(() => {
    if (recState !== 'on') return
    const p = recPunch.current
    if (p && recT >= p.to - recFrom.current + 0.5) void stopRec()
    else if (beatDur > 0 && recT >= beatDur - recFrom.current) { toast('Koniec bitu – nagranie zapisane'); void stopRec() }
  }, [recT, recState]) // eslint-disable-line react-hooks/exhaustive-deps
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
      let kept = false
      if (!t.meta.punch) {
        // puste nagranie nie wypiera z miksu dobrego podejścia (wybór zapisany wprost, bo bez niego wygrywa najnowsze)
        const tid = String(t.meta.track ?? MAIN_TRACK), prev = tid === MAIN_TRACK ? mainTake : trackBase(tid)
        kept = !!t.meta.silent && !!prev && !prev.meta.silent
        rememberBase(tid, kept ? prev!.id : t.id)
      }
      const msg = (p.left ? 'Nagrywanie zatrzymane, bo wyszedłeś z aplikacji. ' : '') + p.msg + (kept ? ' W miksie zostaje poprzednie podejście.' : '')
      lastSaveMsg.current = { msg: /[.!?]$/.test(msg) ? msg : msg + '.', at: performance.now() }
      toast(msg, !!p.meta.silent)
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
      const latency = rec.current.latency, bleed = rec.current.bleedDb, clipped = rec.current.clipped, silent = rec.current.silent, dead = rec.current.dead
      rec.current.close(); rec.current = null
      const buf = await loadBuffer(blob)
      // podejście zapisujemy jako MP3 (ok. 10× mniej miejsca); gdyby kodowanie się nie udało – zostaje WAV
      const file = await toMp3(buf).catch(() => blob)
      const pr = recPunch.current
      const punchRange = pr ? { from: pr.from, to: Math.min(pr.to, recFrom.current + buf.duration) } : null
      if (punchRange && punchRange.to - punchRange.from < 0.3) { toast('Dogrywka za krótka – nagranie skończyło się przed fragmentem.', true); return }
      const punchName = punchRange ? `Dogrywka ${fmtTime(punchRange.from)}–${fmtTime(punchRange.to)}` : null
      const p: PendingTake = {
        blob: file, left: leftApp.current, deferred: false,
        meta: { name: punchName ?? `Podejście ${nextTakeNo(fullOf(takesOf(recTrack.current)))}`, duration: Math.round(buf.duration * 10) / 10, latency, ...(bleed ? { bleed_removed_db: bleed } : {}), ...(clipped ? { clipped: true } : {}), ...(silent ? { silent: true } : {}), ...(silent && !dead ? { quiet: true } : {}),
          at: recFrom.current, ...(recTrack.current !== MAIN_TRACK ? { track: recTrack.current } : {}), ...(punchRange ? { punch: punchRange } : {}) },
        msg: silent && !dead ? 'Uwaga: nagranie jest bardzo ciche, prawie nic w nim nie słychać. Podejdź bliżej telefonu i nagraj jeszcze raz.' : silent ? 'Uwaga: w nagraniu nie ma dźwięku. Sprawdź, czy dostęp do mikrofonu w telefonie jest włączony, a mikrofon nie jest zasłonięty ani zajęty przez inną aplikację. Potem nagraj jeszcze raz.' : (bleed ? `Nagranie zapisane. Usunięto bit z mikrofonu (−${bleed} dB).` : 'Nagranie zapisane.') + (clipped ? ' Uwaga: w nagraniu jest przester – nagraj ciszej albo odsuń telefon.' : ''),
      }
      // W tle system może odciąć sieć – wyślij dopiero po powrocie do aplikacji (efekt wyżej).
      if (document.hidden) setPending({ ...p, deferred: true }); else await saveTake(p)
    } catch (e) { toast(errText(e), true) } finally { rec.current?.close(); rec.current = null; setRecState('idle'); setRecT(0); setLevel(0); setTooLoud(false); leftApp.current = false }
  }

  // Wstecz w trakcie nagrywania: najpierw zapisz podejście (jak przy wyjściu do tła), potem wyjdź z projektu.
  // Wcześniej odmontowanie Studia zamykało mikrofon bez zapisu i nagranie znikało bez słowa.
  const leaveAfterRec = useRef(false)
  const leaveDuringRec = () => {
    leaveAfterRec.current = true
    if (recState === 'count') cancelCount()
    else if (recState === 'on') void stopRec()
  }
  useEffect(() => {
    if (recState !== 'idle' || !leaveAfterRec.current) return
    leaveAfterRec.current = false
    // nieudany zapis zostaje w projekcie (przycisk „Zapisz ponownie”) – nie wychodzimy
    if (!pending) nav('/', { replace: true })
  }, [recState, pending]) // eslint-disable-line react-hooks/exhaustive-deps

  // kalibracja opóźnienia (głośnik → mikrofon)
  const [calOpen, setCalOpen] = useState(false)
  const [cal, setCal] = useState<number | null>(calibratedLatency)
  const [calFirst, setCalFirst] = useState(false)
  const [calBusy, setCalBusy] = useState(false)
  const [calErr, setCalErr] = useState<string | null>(null)
  const runCal = async () => {
    setCalBusy(true); setCalErr(null)
    // Błąd zostaje w okienku kalibracji (toast znikał, a przy wyciszonym telefonie pomiar kończył się bez widocznej podpowiedzi).
    try { const d = await calibrateLatency(); setCal(d); toast(`Opóźnienie: ${Math.round(d * 1000)} ms – zapisane${calibrationUncertain() ? '. Wynik niepewny: w ciszy powtórz kalibrację' : ''} (kod: ${calibrationCode()})`) } catch (e) { setCalErr(errText(e)) } finally { setCalBusy(false) }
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
  const [mixedOnce, setMixedOnce] = useState(() => localStorage.getItem(mixDoneKey(id)) === '1')
  // Okres próbny: miks i master w 2 projektach (serwer pilnuje; usunięcie projektu nie zwraca miejsca).
  // Eksport, master, pobranie i klip: sprawdzane na serwerze przy każdym użyciu, nie tylko przy starcie aplikacji.
  const ensureFull = async (): Promise<boolean> => {
    const r = free ? 'free' : await canExport()
    if (r === 'ok') return true
    if (r === 'offline') toast('Połącz się z internetem, żeby sprawdzić subskrypcję.', true)
    else if (free) nav(planPath(id))
    else { toast('Twoja subskrypcja jest nieaktywna.', true); changed() }
    return false
  }
  const ensureTrial = async (): Promise<boolean> => {
    if (!(await ensureFull())) return false
    let st
    try { st = await getTrialStatus() }
    catch {
      // Bez sieci i bez zapamiętanego stanu przechodzi tylko opłacony plan – okres próbny ma limit projektów.
      if ((await getSubscription().catch(() => null))?.status === 'active') return true
      toast('Połącz się z internetem, żeby sprawdzić limit okresu próbnego.', true); return false
    }
    if (!st.trial || st.projects.includes(id)) return true
    if (st.used >= st.limit) {
      toast(st.resetsLeft > 0 ? 'W okresie próbnym miks i master zrobisz w 2 projektach. Limit możesz raz odnowić w zakładce Konto.' : 'W okresie próbnym miks i master zrobisz w 2 projektach. Pełny dostęp masz po pierwszej płatności.', true)
      return false
    }
    if (!(await ask({ title: 'Odblokować miks i master w tym projekcie?', text: `W okresie próbnym możesz to zrobić w ${st.limit} projektach (wykorzystane: ${st.used}). Usunięcie projektu nie zwraca miejsca.`, ok: 'Odblokuj' }))) return false
    try { await trialClaim(id); return true } catch (e) { toast(errText(e), true); return false }
  }
  // Projekt ma bit, ale jeszcze się wczytuje: miks i master bez bitu dałyby sam wokal (kilka sekund zamiast całego numeru).
  const beatPending = !!beat && !beatBuf
  const exportMix = async () => {
    if (beatPending) { toast(beatErr ? 'Bit się nie wczytał – naciśnij „Spróbuj ponownie” przy bicie' : 'Poczekaj, aż bit się wczyta', true); return }
    if (!(await ensureTrial())) return
    setBusy('export')
    try {
      const mixBuf = await renderMix(beatBuf, vocal, vocalMix, extras)
      // bez tego głośny wokal + bit dają w pliku twardy przester (WAV obcina > 0 dBFS)
      const cut = fitPeak(Array.from({ length: mixBuf.numberOfChannels }, (_, i) => mixBuf.getChannelData(i)))
      const file = await toMp3(mixBuf).catch(() => toWav(mixBuf))
      setToSave({ blob: file, name: `${project?.title || 'BRD'} - miks.${file.type === 'audio/mpeg' ? 'mp3' : 'wav'}` })
      if (cut > 0) toast(`Miks był za głośny – ściszyłem cały plik o ${cut.toString().replace('.', ',')} dB, żeby nie było przesteru. Głośność do publikacji ustawi Master.`)
      setMixedOnce(true); localStorage.setItem(mixDoneKey(id), '1')
    } catch (e) { toast(errText(e), true) } finally { setBusy(null) }
  }
  const [loud, setLoud] = useState<'stream' | 'club'>('stream')
  const [week, reloadWeek] = useData(() => getMasterWeek(id), [id])
  const [masterStep, setMasterStep] = useState('')
  const master = async () => {
    if (beatPending) { toast(beatErr ? 'Bit się nie wczytał – naciśnij „Spróbuj ponownie” przy bicie' : 'Poczekaj, aż bit się wczyta', true); return }
    // master zużywa limit na serwerze: bez sieci od razu komunikat, zamiast ~35 s liczenia na próżno (B7)
    if (!navigator.onLine) { toast('Do zrobienia mastera potrzebny jest internet. Połącz się i spróbuj ponownie.', true); return }
    if (!(await ensureTrial())) return
    setBusy('master')
    try {
      const mixBuf = await renderMix(beatBuf, vocal, vocalMix, extras)
      const r = await runMaster(mixBuf, { targetLufs: loud === 'stream' ? -14 : -11, ceilingDbtp: -1, reference: beatBuf }, setMasterStep)
      setMasterStep('Zapisuję')
      await masterUse(id) // limit tygodniowy w projekcie (usunięcie mastera nie zwalnia miejsca)
      reloadWeek()
      setMasterStep('Zapisuję MP3')
      const file = await toMp3(r.buffer).catch(() => toWav(r.buffer))
      await uploadAsset(file, 'master', id, { name: 'Master', lufs: r.lufs, true_peak: r.truePeak, target: loud, tone: r.tone, tone_gap: r.toneGap, duration: Math.round(r.buffer.duration) }, 'render')
      toast(`Master gotowy: ${String(r.lufs).replace('.', ',')} LUFS`)
      reviewMoment()
      setMixedOnce(true); localStorage.setItem(mixDoneKey(id), '1')
    } catch (e) { toast(limitError(e) ?? errText(e), true) } finally { setBusy(null); setMasterStep('') }
  }

  // wybór bitu
  const [pickOpen, setPickOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  // Eksport miksu i pobranie mastera: wybór – w telefonie (Pobrane / Pliki) albo w chmurze (iCloud, Dysk Google przez systemowe okno).
  // Przy pełnej pamięci telefonu zapis w telefonie się nie uda – wtedy podpowiadamy chmurę, okienko zostaje otwarte.
  const [toSave, setToSave] = useState<{ blob: Blob; name: string } | null>(null)
  const [saveBusy, setSaveBusy] = useState(false)
  const saveTo = async (where: 'device' | 'cloud') => {
    if (!toSave) return
    setSaveBusy(true)
    try {
      if (where === 'device') { toast(`Zapisano: ${await saveToDevice(toSave.blob, toSave.name)}`); setToSave(null); reviewMoment() }
      else { const r = await saveFile(toSave.blob, toSave.name); if (r !== 'cancelled') { setToSave(null); reviewMoment() } if (r === 'downloaded') toast('Plik zapisany w Pobranych') }
    } catch (e) {
      const full = /space|storage|quota|ENOSPC|full/i.test(String((e as Error)?.message))
      toast(full ? 'Brak miejsca w telefonie – zapisz w chmurze.' : `Nie udało się zapisać pliku: ${errText(e)}`, true)
    } finally { setSaveBusy(false) }
  }
  const [backupBusy, setBackupBusy] = useState<'device' | 'share' | null>(null)
  const [backupStep, setBackupStep] = useState('')
  const backup = async (to: 'device' | 'share') => {
    if (!(await ensureFull())) return
    setBackupBusy(to)
    try {
      const { blob, name, missing } = await exportProject(id, setBackupStep)
      const mb = (blob.size / 1048576).toFixed(1).replace('.', ',')
      const warn = missing.length ? `Uwaga: w kopii brakuje plików, których nie udało się odczytać: ${missing.join(', ')}.` : ''
      if (to === 'device') toast([`Kopia zapisana (${mb} MB): ${await saveToDevice(blob, name)}`, warn].filter(Boolean).join('. '), !!warn)
      else await download(blob, name, toast, warn)
    } catch (e) { toast(errText(e), true) } finally { setBackupBusy(null); setBackupStep('') }
  }
  const [clipAudio, setClipAudio] = useState<AudioBuffer | null>(null)
  const [clipOpen, setClipOpen] = useState(false)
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

  // ścieżki: dodanie, zmiany (głośność, panorama, wyciszenie – zapis z opóźnieniem), usunięcie
  const addTrack = async (role: TrackRole) => {
    try { const t = await createTrack(id, role); newTrack.current = t.id; reloadTracks(); setCurTrack(t.id); toast(`Dodano ścieżkę „${t.name}” – nagrywasz na nią`) }
    catch (e) { toast(limitError(e) ?? errText(e), true) }
  }
  const trackTimers = useRef<Record<string, number>>({})
  const changeTrack = (tid: string, patch: Partial<Track>) => {
    setTrackEdits((e) => ({ ...e, [tid]: { ...e[tid], ...patch } }))
    clearTimeout(trackTimers.current[tid])
    trackTimers.current[tid] = window.setTimeout(() => { const cur = { ...tracksData?.find((t) => t.id === tid), ...trackEdits[tid], ...patch }; void updateTrack(tid, { gain: cur.gain, pan: cur.pan, muted: cur.muted }).catch(() => toast('Nie udało się zapisać ustawień ścieżki', true)) }, 500)
  }
  const editTrack = (tid: string, patch: Partial<Track>) => {
    const t = tracks.find((x) => x.id === tid); if (!t) return
    const keys = Object.keys(patch) as (keyof Track)[]
    remember({ key: `${tid}:${keys.join()}`, track: { id: tid, patch: Object.fromEntries(keys.map((k) => [k, t[k]])) } })
    changeTrack(tid, patch)
  }
  const undo = () => {
    const step = undoList.current.pop(); if (!step) return
    setUndoCount(undoList.current.length)
    if (step.track) { if (tracks.some((t) => t.id === step.track!.id)) changeTrack(step.track.id, step.track.patch); return }
    if ('tune' in step.mix! || 'denoise' in step.mix!) stopPlay()
    if (step.mix!.style) prevStyle.current = step.mix!.style // powrót na Auto ma oddać zapamiętane suwaki, a nie dobierać je od nowa
    // cofnięty pierwszy ręczny ruch suwaka Wokal = głośność znowu dobiera automat
    if (step.manualOf) localStorage.removeItem(manualKey(step.manualOf))
    // krok z innego podejścia nie ma już głośności wokalu – przelicz ją dla obecnego
    if (('polish' in step.mix! || 'duck' in step.mix!) && !('vocalGain' in step.mix!) && mainTake && !localStorage.getItem(manualKey(mainTake.id))) localStorage.removeItem(autoKey(mainTake.id))
    setMix((m) => ({ ...m, ...step.mix }))
  }
  const removeTrack = async (t: Track) => { try { await deleteTrack(t, allTakes); undoList.current = undoList.current.filter((u) => u.track?.id !== t.id); setUndoCount(undoList.current.length); if (curTrack === t.id) setCurTrack(MAIN_TRACK); reloadTracks() } catch (e) { toast(errText(e), true) } }
  const trackLimit = notesApi.limits?.tracks ?? 4
  const curTakes = takesOf(curTrack)
  const curBase = curTrack === MAIN_TRACK ? mainTake : trackBase(curTrack)
  // Gwiazdka w trakcie odsłuchu miksu: gdy nowe podejście (z efektami) jest gotowe, miks gra dalej od tego samego miejsca już z nim.
  const swapOnReady = useRef<number | null>(null)
  const setBase = (t: Asset) => {
    if (t.id === curBase?.id) return
    if (playing === 'mix' && !looping) swapOnReady.current = performance.now()
    rememberBase(curTrack, t.id)
  }
  const vocalReady = !!vocal && mainComp?.sig === mainSig && (!mix.denoise || cleanReady) && (!mix.tune || tuneReady)
  useEffect(() => {
    const since = swapOnReady.current
    if (since == null) return
    if (playing !== 'mix' || looping) { swapOnReady.current = null; return }
    if (!vocalReady) return
    // harmonie i dodatkowe ścieżki liczą się dłużej – czekamy na nie najwyżej 4 s
    if (!extrasReady && performance.now() - since < 4000) { const tm = setTimeout(() => setProcTick((x) => x + 1), 500); return () => clearTimeout(tm) }
    swapOnReady.current = null
    playFrom('mix', player.current.position())
  }, [vocal, vocalReady, extrasReady, procTick, playing, looping]) // eslint-disable-line react-hooks/exhaustive-deps

  if (project === null) return <div className="screen no-tabs"><TopBar title="Projekt" back /><div className="empty">Nie ma takiego projektu.</div></div>

  void mixedOnce // zmiana po eksporcie odświeża etapy (stan jest w localStorage)
  const done = project ? stagesDone(project, assets ?? []) : [false, false, false, false]
  const stepCls = (i: number) => stageClass(done, i)
  const progress = songDur ? Math.min(1, pos / songDur) : 0
  const timeRow = <div className="row small dim" style={{ marginTop: 6 }}>
    <span className="grow" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtTime(pos)} / {fmtTime(songDur)}</span>
    {pos > 0.05 && recState === 'idle' && <button className="small" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 0' }} onClick={() => seekTo(0)}><SkipBack size={14} />Od początku</button>}
  </div>
  const masterLimit = notesApi.limits?.masters ?? 5
  const projectInCloud = !!cloud?.used.includes(id)
  const cloudFull = !!cloud && !projectInCloud && cloud.used.length >= cloud.projects
  const weekLimit = week?.limit ?? masterLimit
  const mastersFull = !!week && week.used >= weekLimit
  const resetDays = week?.resetsAt ? Math.max(1, Math.ceil((new Date(week.resetsAt).getTime() - Date.now()) / 864e5)) : null
  const stopAll = () => {
    if (recState === 'count') cancelCount()
    else if (recState === 'on') void stopRec()
    if (playing) stopPlay()
  }

  return (
    <div className="screen no-tabs">
      <TopBar title={project?.title ?? ''} back backTo="/" onBack={recState !== 'idle' ? leaveDuringRec : undefined} right={<button className="icon-btn" onClick={() => setMenuOpen(true)} aria-label="Więcej"><MoreHorizontal size={20} /></button>} />
      <OfflineBanner />
      <div className="steps">
        {STAGES.map((s, i) => <div key={s} className={'step ' + stepCls(i)}><div className="bar" />{s}</div>)}
      </div>

      {/* 1. BIT */}
      <section className="card stage">
        <div className="stage-head">
          <span className={'stage-num ' + stepCls(0)}>{done[0] ? <Check size={16} /> : 1}</span>
          <h2>Bit</h2>
          {beat && !free && <button className="btn sm" onClick={() => setPickOpen(true)}>Zmień</button>}
        </div>
        {beat ? (
          <>
            <div className="row" style={{ marginBottom: 10 }}>
              <button className="icon-btn play" onClick={() => toggle('beat')} disabled={!beatBuf || recState !== 'idle'} aria-label="Odsłuch bitu">
                {playing === 'beat' ? <Pause size={20} /> : beatBuf ? <Play size={20} style={{ marginLeft: 2 }} /> : beatErr ? <Music2 size={18} /> : <Loader2 size={18} className="spin" />}
              </button>
              <div className="grow"><div className="item-title ellipsis">{beatName(beat)}</div><div className="item-sub">{beatInfo(beat)}</div></div>
              {beatErr && <button className="btn sm" onClick={() => { beatAuto.current.n = 0; setBeatTry((x) => x + 1) }}>Spróbuj ponownie</button>}
            </div>
            <Wave data={beatPeaks} progress={progress} height={48} dur={beatBuf ? songDur : 0} onSeek={seekTo} />
            {beatBuf && timeRow}
          </>
        ) : (
          <div className="stack">
            <p className="muted" style={{ margin: 0 }}>Na czym nagrywasz? Wybierz bit z katalogu BRD Studio albo wgraj własny.</p>
            <button className="btn primary block" onClick={() => setPickOpen(true)}><Disc3 size={18} />Katalog bitów BRD Studio</button>
            <div className="row">
              <button className="btn grow" onClick={() => setPickOpen(true)}><Music2 size={18} />Moje bity</button>
              <button className="btn grow" onClick={() => file.current?.click()}><Upload size={18} />Wgraj</button>
            </div>
            {BEAT_GEN && <button className="btn block" onClick={() => nav(`/generuj?p=${id}`)}><Sparkles size={18} />Wygeneruj z opisu<span className="tag">1 moneta</span></button>}
          </div>
        )}
      </section>

      <LyricsCard projectId={id} api={notesApi} activeId={noteId} setActiveId={setNoteId} onOpen={() => setPrompterOpen(true)} />

      {/* 2. NAGRAJ */}
      <section className={'card stage' + (!done[0] ? ' locked' : '')}>
        <div className="stage-head"><span className={'stage-num ' + stepCls(1)}>{done[1] ? <Check size={16} /> : 2}</span><h2>Nagraj wokal</h2></div>
        <TrackChips projectId={id} tracks={tracks} cur={curTrack} setCur={setCurTrack} limit={trackLimit} cost={notesApi.limits?.slotCost ?? 1} onAdd={addTrack} onLocked={free ? () => nav(planPath(id)) : undefined} onBought={() => { notesApi.reloadLimits(); reloadTracks() }} />
        {curTrack !== MAIN_TRACK && !takes.length && <p className="small muted" style={{ marginTop: 0 }}>Najpierw nagraj główny wokal – dodatkowe ścieżki nagrywasz do niego.</p>}
        <div className="row small muted" style={{ marginBottom: 8 }}><Headphones size={16} /><span className="grow">Najlepiej w słuchawkach. Bez nich aplikacja usunie bit z nagrania.</span>
          <button className="small grad-text" style={{ fontWeight: 700, whiteSpace: 'nowrap' }} onClick={() => setCalOpen(true)}>{cal ? `${Math.round(cal * 1000)} ms` : 'Kalibruj'}</button></div>
        <div className="rec-wrap">
          <button className={'rec-btn' + (recState === 'on' || recState === 'count' ? ' on' : '')} disabled={!done[0] || recState === 'saving' || (recState === 'idle' && !beatBuf)}
            onClick={recState === 'on' ? stopRec : recState === 'count' ? cancelCount : () => void startRec()} aria-label={recState === 'idle' ? 'Nagrywaj' : 'Zatrzymaj'}>
            <span className="core" />
          </button>
          <div className="timer">{recState === 'saving' ? (bleedOn && beatBuf ? 'Czyszczę i zapisuję…' : 'Zapisuję…') : recState === 'count' ? `Start za ${count}` : recState === 'idle' && beat && !beatBuf ? (beatErr ? 'Bit się nie wczytał' : 'Wczytuję bit…') : fmtTime(recT)}</div>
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
        {beatBuf && <FragmentPanel dur={beatDur} frag={frag} setFrag={setFrag} looping={looping} onLoop={() => void toggleLoop()} disabled={recState !== 'idle'} />}
        {curTrack !== MAIN_TRACK && <div className="row small" style={{ marginTop: 10 }}><span className="grow"><b>Słyszę główny wokal przy nagrywaniu</b><br /><span className="muted">Najlepiej w słuchawkach – bez nich wokal wpadnie do mikrofonu.</span></span>
          <Switch on={hearMain} onChange={(v) => { setHearMain(v); localStorage.setItem('brd-hear-main', v ? 'on' : 'off') }} /></div>}
        <div className="row small" style={{ marginTop: 10 }}><span className="grow"><b>Usuń bit z mikrofonu</b><br /><span className="muted">Gdy nagrywasz bez słuchawek, odejmuje bit, który wpadł do nagrania.</span></span>
          <Switch on={bleedOn} onChange={(v) => { setBleedOn(v); setRemoveBleed(v) }} /></div>
        {pending && (
          <div className="list-item" style={{ padding: 10, marginTop: 16 }}>
            <div className="grow"><div className="item-title small">{String(pending.meta.name)} – niezapisane</div><div className="item-sub">Nagranie jest w telefonie, czeka na wysłanie.</div></div>
            <button className="btn sm primary" disabled={pendingBusy} onClick={() => void saveTake(pending)}>{pendingBusy ? <Loader2 size={16} className="spin" /> : 'Zapisz ponownie'}</button>
          </div>
        )}
        {curTakes.length > 0 && <div className="section-title" style={{ marginTop: 16 }}>Podejścia · {curTrack === MAIN_TRACK ? 'główny wokal' : tracks.find((t) => t.id === curTrack)?.name}</div>}
        {curTakes.map((t) => {
          const pr = t.meta.punch as { from: number; to: number } | undefined
          const isBase = !pr && t.id === curBase?.id
          return (
            <div key={t.id} className="list-item" style={{ padding: 10 }}>
              {pr ? <Switch on={t.meta.active !== false} onChange={(v) => void updateAssetMeta(t, { active: v })} />
                : <button className="icon-btn" onClick={() => setBase(t)} aria-label="Wybierz jako główne">
                    <Star size={18} fill={isBase ? '#FFC24D' : 'none'} color={isBase ? '#FFC24D' : 'currentColor'} />
                  </button>}
              <button className="icon-btn" disabled={recState !== 'idle'} onClick={() => void playTake(t)} aria-label={playing === `take:${t.id}` ? 'Zatrzymaj podejście' : 'Odsłuchaj podejście'}>
                {takeLoading === t.id ? <Loader2 size={18} className="spin" /> : playing === `take:${t.id}` ? <Pause size={18} /> : <Play size={18} style={{ marginLeft: 2 }} />}
              </button>
              <div className="grow"><div className="item-title small">{(t.meta.name as string) ?? 'Podejście'}</div>
                <div className="item-sub">{pr ? (t.meta.active !== false ? `zastępuje ${fmtTime(pr.from)}–${fmtTime(pr.to)} w miksie` : 'wyłączona z miksu') : `${t.meta.recovered ? 'odzyskane z pamięci telefonu' : fmtTime(Number(t.duration_s ?? 0))}${isBase ? ' · w miksie' : ''}`}{t.meta.clipped ? ' · przester' : ''}{t.meta.quiet ? ' · bardzo ciche' : t.meta.silent ? ' · bez dźwięku' : ''}</div></div>
              <button className="icon-btn" onClick={async () => { if (await ask({ title: pr ? 'Usunąć tę dogrywkę?' : 'Usunąć to podejście?', ok: 'Usuń', danger: true })) { if (playing === `take:${t.id}`) stopPlay(); await deleteAsset(t) } }} aria-label="Usuń"><Trash2 size={18} /></button>
            </div>
          )
        })}
        {curTakes.some((t) => t.meta.punch) && <p className="small dim" style={{ marginBottom: 0 }}>Gwiazdka = podejście bazowe. Włączone dogrywki zastępują w nim swoje fragmenty (nowsza wygrywa).</p>}
      </section>

      {/* 3. MIKS */}
      <section className={'card stage' + (!done[1] ? ' locked' : '')}>
        <div className="stage-head">
          <span className={'stage-num ' + stepCls(2)}>{done[2] ? <Check size={16} /> : 3}</span><h2>Miks</h2>
          <button className="icon-btn" disabled={!undoCount} style={undoCount ? undefined : { opacity: 0.35 }} onClick={undo} aria-label="Cofnij zmianę w miksie"><Undo2 size={19} /></button>
          <button className="icon-btn play" disabled={!vocal || recState !== 'idle'} onClick={() => toggle('mix')} aria-label="Odsłuch miksu">{playing === 'mix' ? <Pause size={20} /> : <Play size={20} style={{ marginLeft: 2 }} />}</button>
        </div>
        {vocal && <div style={{ marginBottom: 12 }}><Wave data={beatPeaks} progress={progress} height={40} dur={songDur} onSeek={seekTo} />{timeRow}</div>}
        <div className="slider-row"><span className="small muted">Bit</span><input type="range" min={0} max={1.2} step={0.01} value={mix.beatGain} onChange={(e) => editMix({ ...mix, beatGain: +e.target.value })} /><span className="small">{Math.round(mix.beatGain * 100)}</span></div>
        <div className="slider-row"><span className="small muted">Wokal</span><input type="range" min={0} max={VOCAL_GAIN_MAX} step={0.01} value={mix.vocalGain} onChange={(e) => { const first = mainTake && !localStorage.getItem(manualKey(mainTake.id)) ? mainTake.id : undefined; if (first) localStorage.setItem(manualKey(first), '1'); editMix({ ...mix, vocalGain: +e.target.value }, first) }} /><span className="small">{Math.round(mix.vocalGain * 100)}</span></div>
        <div className="slider-row"><span className="small muted">Przesunięcie</span><input type="range" min={-0.3} max={0.3} step={0.005} value={mix.vocalOffset} onChange={(e) => editMix({ ...mix, vocalOffset: +e.target.value })} /><span className="small">{Math.round(mix.vocalOffset * 1000)}ms</span></div>
        <div className="row" style={{ marginTop: 14 }}><div className="grow"><div style={{ fontWeight: 700 }}>Odszum wokal {cleaning && <Loader2 size={14} className="spin" style={{ verticalAlign: -2 }} />}</div>
          <div className="small muted">{cleaning ? `Usuwam szum… ${Math.round(cleanP * 100)}%` : 'Szum pokoju, wentylator, komputer. Przy śpiewie posłuchaj, czy nie ucina cichych końcówek.'}</div></div>
          <Switch on={mix.denoise} onChange={(v) => { stopPlay(); editMix({ ...mix, denoise: v }) }} /></div>
        {mix.denoise && <div className="seg" style={{ marginTop: 10 }}>
          {([[0.5, 'Lekko'], [0.8, 'Średnio'], [1, 'Mocno']] as const).map(([v, t]) => <button key={v} className={mix.denoiseAmt === v ? 'on' : ''} onClick={() => { stopPlay(); editMix({ ...mix, denoiseAmt: v }) }}>{t}</button>)}
        </div>}
        <div className="row" style={{ marginTop: 14 }}><div className="grow"><div style={{ fontWeight: 700 }}>Wygładzenie wokalu</div><div className="small muted">Filtr dołu, obecność, kompresja, tłumienie syczących „s”{eq ? ` · dopasowane do głosu: obecność +${eq.presenceDb.toLocaleString('pl-PL')} dB${eq.mudDb < 0 ? `, buczenie ${eq.mudDb.toLocaleString('pl-PL')} dB` : ''}` : ''}</div></div><Switch on={mix.polish} onChange={(v) => toggleAuto({ polish: v })} /></div>
        <div className="row" style={{ marginTop: 14 }}><div className="grow"><div style={{ fontWeight: 700 }}>Ściszaj bit pod wokalem</div><div className="small muted">Bit cichnie o 3,5 dB, gdy śpiewasz – wokal jest wyraźniejszy</div></div><Switch on={mix.duck} onChange={(v) => toggleAuto({ duck: v })} /></div>
        <StylePanel mix={mix} setMix={editMix} autoInfo={autoInfo} hasKey={!!(tuneKey ?? beatKey?.key)} />
        <div className="slider-row" style={{ marginTop: 4 }}><span className="small muted">Pogłos</span><input type="range" min={0} max={0.5} step={0.01} value={mix.reverb} onChange={(e) => editMix({ ...mix, reverb: +e.target.value })} /><span className="small">{Math.round(mix.reverb * 200)}%</span></div>
        <TrackMixer tracks={tracks} onChange={editTrack} onDelete={(t) => void removeTrack(t)} busy={prepping} />
        <div className="row" style={{ marginTop: 14 }}>
          <div className="grow"><div style={{ fontWeight: 700 }}>BRD TUNE {tuning && <Loader2 size={14} className="spin" style={{ verticalAlign: -2 }} />}</div>
            <div className="small muted">{tuning ? 'Stroję wokal…' : 'Strojenie wokalu do tonacji bitu'}</div></div>
          <Switch on={mix.tune} onChange={(v) => { stopPlay(); editMix({ ...mix, tune: v }) }} />
        </div>
        {mix.tune && <div className="stack" style={{ marginTop: 10 }}>
          <div className="seg">
            <button className={mix.tuneSpeed === 'natural' ? 'on' : ''} onClick={() => editMix({ ...mix, tuneSpeed: 'natural' })}>Naturalnie</button>
            <button className={mix.tuneSpeed === 'hard' ? 'on' : ''} onClick={() => editMix({ ...mix, tuneSpeed: 'hard' })}>Mocny efekt</button>
          </div>
          <label className="row small" style={{ gap: 10 }}>
            <span className="muted">Tonacja</span>
            <select className="input grow" style={{ padding: '8px 10px' }} value={mix.tuneKey} onChange={(e) => editMix({ ...mix, tuneKey: e.target.value })}>
              <option value="auto">{beatKey === null ? 'Z bitu (sprawdzam…)' : beatKey.key ? `Z bitu: ${keyName(beatKey.key)}${beatKey.from === 'analiza' ? ' (rozpoznana)' : ''}` : 'Z bitu: niepewna → półtony'}</option>
              <option value="chromatic">Wszystkie półtony</option>
              {[false, true].flatMap((minor) => NOTES.map((_, r) => ({ root: r, minor }))).map((k) => <option key={keyId(k)} value={keyId(k)}>{keyName(k)}</option>)}
            </select>
          </label>
        </div>}
        <div className="spacer" />
        {free ? <button className="btn block" disabled={!done[1]} onClick={() => nav(planPath(id))}><Lock size={18} />Eksportuj miks (MP3)</button> :
        <button className="btn block" disabled={!vocal || busy !== null || beatPending} onClick={exportMix}>{busy === 'export' || (vocal && beatPending && !beatErr) ? <Loader2 size={18} className="spin" /> : <Download size={18} />}{vocal && beatPending ? (beatErr ? 'Bit się nie wczytał' : 'Wczytuję bit…') : 'Eksportuj miks (MP3)'}</button>}
        {free && <p className="small muted" style={{ marginBottom: 0 }}>Plik z miksem i master dostaniesz w planie BRD Studio. Pierwsze 3 dni bez opłat, a ten utwór zostaje.</p>}
        {!free && project?.catalog_beat_id && <p className="small muted" style={{ marginBottom: 0 }}>Numer na bicie z katalogu możesz wydać w serwisach streamingowych i na YouTube. Bit nie jest na wyłączność – nie zgłaszaj go ani numeru do YouTube Content ID i podobnych systemów.</p>}
      </section>

      {/* 4. MASTER */}
      <section className={'card stage' + (!done[1] ? ' locked' : '')}>
        <div className="stage-head"><span className={'stage-num ' + stepCls(3)}>{done[3] ? <Check size={16} /> : 4}</span><h2>Master</h2></div>
        <p className="muted small" style={{ marginTop: 0 }}>Barwa, kompresja i limiter. Wyrównana głośność, bez przesterów na szczytach.</p>
        {free ? <button className="btn primary block" disabled={!done[1]} onClick={() => nav(planPath(id))}><Lock size={18} />Zrób master</button> : <>
        <div className="seg loud" style={{ marginBottom: 12 }}>
          <button className={loud === 'stream' ? 'on' : ''} onClick={() => setLoud('stream')}>Streaming · -14 LUFS</button>
          <button className={loud === 'club' ? 'on' : ''} onClick={() => setLoud('club')}>Głośno · -11 LUFS</button>
        </div>
        <div className="row small muted" style={{ marginBottom: 8 }}><span className="grow">Mastery w tym tygodniu (całe konto): {week?.used ?? 0}/{weekLimit}{resetDays ? ` · reset za ${resetDays} ${resetDays === 1 ? 'dzień' : 'dni'}` : ''}</span>
          {mastersFull && <BuySlot projectId={id} kind="masters" cost={notesApi.limits?.slotCost ?? 1} onDone={() => { notesApi.reloadLimits(); reloadWeek() }} />}</div>
        {mastersFull && <p className="small muted" style={{ marginTop: 0 }}>Tygodniowy limit masterów na koncie jest wykorzystany. Usunięcie mastera nie zwalnia miejsca – dokup 1 master za monetę albo poczekaj na reset.</p>}
        <button className="btn primary block" disabled={!vocal || busy !== null || mastersFull || beatPending} onClick={master}>{busy === 'master' ? <><Loader2 size={18} className="spin" />{masterStep || 'Robię master'}…</> : <><Wand2 size={18} />Zrób master</>}</button>
        <div className="row small muted" style={{ marginBottom: 10, alignItems: 'flex-start', gap: 8 }}><Smartphone size={16} style={{ flex: 'none', marginTop: 1 }} />
          <span className="grow">Nagrania i mastery są zapisane w tym telefonie. Usunięcie aplikacji je kasuje – ważny master zapisz w chmurze.
            {cloud && <> Kopie w chmurze: {cloud.used.length}/{cloud.projects} projektów{projectInCloud ? ' (ten projekt już jest)' : ''}.</>}</span></div>
        {cloudFull && masters.some((m) => m.meta.local && !m.meta.cloud_id) && <div className="row small muted" style={{ marginBottom: 8 }}>
          <span className="grow">Brak miejsca w chmurze na kolejny projekt.</span>
          <BuySlot projectId={id} kind="cloud_projects" cost={cloud?.slotCost ?? 1} onDone={reloadCloud} /></div>}
        </>}
        {!free && masters.map((m) => (
          <div key={m.id} className="list-item" style={{ marginTop: 12, padding: 10, flexWrap: 'wrap', rowGap: 6 }}>
            <MasterPlay a={m} disabled={recState !== 'idle'} onBefore={stopPlay} />
            <div className="grow small" style={{ minWidth: 150 }}><div style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{m.meta.lufs != null ? `${String(m.meta.lufs).replace('.', ',')} LUFS · ${String(m.meta.true_peak).replace('.', ',')} dB` : 'Master'}</div>
              <div className="dim">{new Date(m.created_at).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div></div>
            <div className="row" style={{ gap: 4, marginLeft: 'auto' }}>
            <button className="icon-btn" onClick={async () => { if (!(await ensureFull())) return; const u = await assetUrl(m); if (u) { const b = await (await fetch(u)).blob(); setToSave({ blob: b, name: `${project?.title || 'BRD'} - master.${/mpeg|mp3/.test(String(m.meta.mime || b.type)) ? 'mp3' : 'wav'}` }) } }} aria-label="Pobierz"><Download size={18} /></button>
            <button className="icon-btn" onClick={async () => { if (!(await ensureFull())) return; const u = await assetUrl(m); if (!u) return; try { setClipAudio(await loadBuffer(u, false)); setClipOpen(true) } catch (e) { toast(errText(e), true) } }} aria-label="Klip MP4"><Film size={18} /></button>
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

      <ClipSheet open={clipOpen} onClose={() => { setClipOpen(false); setClipAudio(null) }} audio={clipAudio} title={project?.title ?? 'BRD'} onSave={(b, n) => download(b, n, toast)} />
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

      <Sheet open={calOpen} onClose={() => { setCalOpen(false); setCalFirst(false); setCalErr(null) }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Kalibracja opóźnienia</h2>
        <p className="muted small" style={{ marginTop: 0 }}>Telefon zmierzy, ile trwa droga dźwięku z głośnika do mikrofonu, i wyrówna nagrania z bitem.
          Zdejmij słuchawki, podgłośnij multimedia (przy wyciszonym telefonie pomiar się nie uda), połóż telefon na stole i bądź cicho przez 4 sekundy.</p>
        {calFirst && !cal && <p className="small" style={{ marginTop: 0 }}><b>Zanim nagrasz pierwszy raz:</b> bez kalibracji wokal może być lekko spóźniony względem bitu. Pomiar trwa 4 sekundy i zostaje zapamiętany.</p>}
        {cal && <p className="small">Zapisane: <b>{Math.round(cal * 1000)} ms</b></p>}
        {calErr && <p className="small" role="alert" style={{ color: '#FF4D5E', fontWeight: 600 }}>{calErr}</p>}
        <button className="btn primary block" disabled={calBusy} onClick={runCal}>{calBusy ? <><Loader2 size={18} className="spin" />Słucham kliknięć…</> : 'Zmierz'}</button>
        {cal && <button className="btn ghost block" onClick={() => { clearCalibration(); setCal(null) }}>Wróć do automatycznego</button>}
        {calFirst && <button className="btn ghost block" disabled={calBusy} onClick={() => { setCalOpen(false); setCalFirst(false); void startRec(true) }}>{cal ? 'Nagrywaj' : 'Pomiń i nagrywaj'}</button>}
        <p className="small dim" style={{ marginBottom: 0 }}>Słuchawki Bluetooth mają duże, zmienne opóźnienie – do nagrywania lepsze są przewodowe. Przesunięcie możesz też poprawić suwakiem w miksie.</p>
      </Sheet>

      <Sheet open={!!toSave} onClose={() => { if (!saveBusy) setToSave(null) }}>
        <h2 style={{ margin: '0 0 6px', fontSize: 20 }}>Gdzie zapisać?</h2>
        <p className="small muted" style={{ marginTop: 0 }}>{toSave?.name} · {toSave ? (toSave.blob.size / 1048576).toFixed(1).replace('.', ',') : 0} MB</p>
        <button className="btn primary block" disabled={saveBusy} onClick={() => void saveTo('device')}>{saveBusy ? <Loader2 size={18} className="spin" /> : <Smartphone size={18} />}{Capacitor.getPlatform() === 'ios' ? 'W telefonie (Pliki → BRD Studio)' : 'W telefonie (Pobrane → BRD Studio)'}</button>
        <button className="btn block" disabled={saveBusy} onClick={() => void saveTo('cloud')}><Cloud size={18} />{Capacitor.getPlatform() === 'ios' ? 'W iCloud Drive lub innej chmurze' : 'Na Dysku Google lub w innej chmurze'}</button>
        <p className="small dim" style={{ marginBottom: 0 }}>{Capacitor.getPlatform() === 'ios' ? 'Chmura: wybierz „Zapisz w Plikach” → iCloud Drive.' : 'Chmura: wybierz „Dysk” w oknie udostępniania.'} Przydaje się, gdy w telefonie brakuje miejsca.</p>
        <button className="btn ghost block" disabled={saveBusy} onClick={() => setToSave(null)} style={{ marginTop: 8 }}>Zamknij</button>
      </Sheet>

      <Sheet open={menuOpen} onClose={() => setMenuOpen(false)}>
        <button className="btn block" onClick={async () => { setMenuOpen(false); const t = await askText({ title: 'Zmień nazwę numeru', value: project?.title, max: 120 }); if (t) await updateProject(id, { title: t }) }}><Pencil size={18} />Zmień nazwę</button>
        {!free && <><button className="btn block" disabled={!!backupBusy} onClick={() => void backup('device')}>{backupBusy === 'device' ? <><Loader2 size={18} className="spin" />{backupStep || 'Przygotowuję'}…</> : <><Download size={18} />{Capacitor.getPlatform() === 'ios' ? 'Zapisz kopię w telefonie' : 'Zapisz kopię w Pobranych'}</>}</button>
        <button className="btn block" disabled={!!backupBusy} onClick={() => void backup('share')}>{backupBusy === 'share' ? <><Loader2 size={18} className="spin" />{backupStep || 'Przygotowuję'}…</> : <><Share2 size={18} />{Capacitor.getPlatform() === 'ios' ? 'Kopia do iCloud lub Dysku' : 'Wyślij kopię (Dysk Google, Quick Share)'}</>}</button>
        <p className="small dim" style={{ margin: '6px 0 0' }}>Jeden plik z nagraniami (MP3), tekstami i ustawieniami. Wczytasz go na liście projektów, także na innym telefonie.</p></>}
        <div className="spacer" />
        <button className="btn block danger" onClick={async () => {
          const st = await getTrialStatus().catch(() => null)
          const trialNote = st?.trial && st.projects.includes(id) ? ` Ten projekt zajmuje 1 z ${st.limit} miejsc okresu próbnego – usunięcie nie zwróci miejsca.` : free ? ' To Twój darmowy utwór – drugiego bez planu nie zrobisz.' : ''
          if (await ask({ title: 'Usunąć projekt razem z nagraniami?', text: 'Nagrań, miksów i masterów z tego projektu nie da się odzyskać.' + trialNote, ok: 'Usuń projekt', danger: true })) { await deleteProject(id); nav('/', { replace: true }) } }}><Trash2 size={18} />Usuń projekt</button>
      </Sheet>
    </div>
  )
}

function MasterPlay({ a, onBefore, disabled }: { a: Asset; onBefore: () => void; disabled?: boolean }) {
  const [audio] = useState(() => new Audio())
  const [on, setOn] = useState(false)
  useEffect(() => () => { audio.pause(); releaseHtmlAudio(audio) }, [audio])
  return (
    <button className="icon-btn play" disabled={disabled} aria-label={on ? 'Pauza' : 'Odtwórz master'} onClick={async () => {
      if (on) { audio.pause(); setOn(false); releaseHtmlAudio(audio); return }
      onBefore()
      claimHtmlAudio(audio, () => { audio.pause(); setOn(false) })
      if (!audio.src) { const u = await assetUrl(a); if (!u) return; audio.src = u }
      audio.onended = () => { setOn(false); releaseHtmlAudio(audio) }
      try { await audio.play(); setOn(true) } catch { releaseHtmlAudio(audio) }
    }}>{on ? <Pause size={20} /> : <Play size={20} style={{ marginLeft: 2 }} />}</button>
  )
}
