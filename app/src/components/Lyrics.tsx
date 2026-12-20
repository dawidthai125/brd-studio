// Notatnik z tekstem utworu: arkusze w projekcie + pełnoekranowy podgląd do nagrywania
// (odliczanie, przybliżanie palcami, powolne przewijanie z regulowaną prędkością).
import { useCallback, useEffect, useRef, useState } from 'react'
import { Plus, Trash2, Maximize2, Minimize2, Play, Pause, Square, Loader2, Lock, Minus } from 'lucide-react'
import { listNotes, createNote, saveNote, saveDraftFile, syncDraftFiles, noteBody, isOffline, deleteNote, getProjectLimits, buyProjectSlot, buyCloudProjectSlot, buyTrackSlots, limitError, NOTE_CHARS, type Note, type ProjectLimits } from '../lib/api'
import { Drafts } from '../lib/drafts'
import { fmtTime } from '../lib/audio'
import { useNavigate } from 'react-router-dom'
import { planPath, useFree } from './free'
import { ask, askText, errText, useData, useToast } from './ui'

// ---------- ustawienia zapamiętane na urządzeniu ----------
const LS_COUNT = 'brd-odliczanie'
const LS_OPEN = 'brd-tekst-przy-nagrywaniu'
const LS_FONT = 'brd-tekst-rozmiar'
const LS_SCROLL = 'brd-tekst-przewijanie'
const LS_SPEED = 'brd-tekst-predkosc'
export const countdownSecs = () => { const v = Number(localStorage.getItem(LS_COUNT) ?? 3); return Number.isFinite(v) ? Math.min(10, Math.max(0, Math.round(v))) : 3 }
export const setCountdownSecs = (v: number) => localStorage.setItem(LS_COUNT, String(v))
export const openLyricsOnRec = () => localStorage.getItem(LS_OPEN) !== '0'
export const setOpenLyricsOnRec = (v: boolean) => localStorage.setItem(LS_OPEN, v ? '1' : '0')
const FONT_MIN = 14, FONT_MAX = 72

// ---------- arkusze projektu ----------
export function useNotes(projectId: string) {
  const toast = useToast()
  const [notes, reload] = useData(async () => { await syncDraftFiles(projectId); return listNotes(projectId) }, [projectId])
  const [limits, reloadLimits] = useData<ProjectLimits>(() => getProjectLimits(projectId), [projectId])
  const [local, setLocal] = useState<Record<string, string>>({}) // treść w trakcie pisania (przed zapisem)
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const warned = useRef(false) // o braku internetu mówimy raz, nie po każdej przerwie w pisaniu
  const draftsRef = useRef<Drafts | null>(null)
  const drafts = draftsRef.current ??= new Drafts({
    load: noteBody, save: (id, body) => saveNote(id, { body }), max: NOTE_CHARS, persist: (id, d) => void saveDraftFile(projectId, id, d),
    merged: (id, body) => { setLocal((l) => ({ ...l, [id]: body })); toast('Ten tekst zmieniono też na innym urządzeniu. Obie wersje są w arkuszu, jedna pod drugą.') },
  })

  const flush = useCallback(async (id: string) => {
    clearTimeout(timers.current[id])
    try { await drafts.flush(id); warned.current = false } catch (e) {
      if (!isOffline(e)) { toast(`Nie zapisałem tekstu: ${errText(e)}. Zostaje w telefonie, spróbuję ponownie.`, true); return }
      if (!warned.current) { warned.current = true; toast('Brak internetu. Tekst jest zapisany w telefonie i wyśle się sam po powrocie sieci.') }
    }
  }, [toast, drafts])
  const edit = (id: string, body: string) => {
    const b = body.slice(0, NOTE_CHARS)
    drafts.edit(id, b, notes?.find((n) => n.id === id)?.body ?? '')
    setLocal((l) => ({ ...l, [id]: b }))
    clearTimeout(timers.current[id])
    timers.current[id] = setTimeout(() => void flush(id), 700)
  }
  // niewysłany tekst z poprzedniego otwarcia: pokaż go od razu i wyślij
  useEffect(() => {
    for (const n of notes ?? []) {
      if (drafts.pending().includes(n.id)) continue
      const body = drafts.restore(n.id); if (body == null) continue
      setLocal((l) => ({ ...l, [n.id]: body })); void flush(n.id)
    }
  }, [notes, drafts, flush])
  // zapisz przy wyjściu z ekranu, przy schowaniu aplikacji i po powrocie internetu
  useEffect(() => {
    const all = () => drafts.pending().forEach((id) => void flush(id))
    const onVis = () => all()
    document.addEventListener('visibilitychange', onVis); window.addEventListener('online', all)
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('online', all); all() }
  }, [flush, drafts])

  const bodyOf = (n: Note) => local[n.id] ?? n.body
  const add = async (): Promise<Note | null> => {
    try { const n = await createNote(projectId, `Tekst ${(notes?.length ?? 0) + 1}`); reload(); return n }
    catch (e) { toast(limitError(e) ?? errText(e), true); return null }
  }
  const remove = async (n: Note) => {
    clearTimeout(timers.current[n.id])
    try { await deleteNote(n.id); drafts.drop(n.id); reload() } catch (e) { toast(errText(e), true) }
  }
  const rename = async (n: Note, title: string) => { try { await saveNote(n.id, { title }); reload() } catch (e) { toast(errText(e), true) } }
  return { notes, limits, bodyOf, edit, add, remove, rename, reload, reloadLimits }
}

// Przycisk „dokup miejsce za coin” – wspólny dla arkuszy i masterów.
export function BuySlot({ projectId, kind, cost, onDone }: { projectId: string; kind: 'notes' | 'masters' | 'cloud_projects' | 'tracks'; cost: number; onDone: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const q = kind === 'notes' ? 'Dokupić arkusz w tym projekcie' : kind === 'masters' ? 'Dokupić jeszcze 1 master na tydzień' : kind === 'tracks' ? 'Dokupić ścieżkę wokalu' : 'Dokupić miejsce na kopie w chmurze dla jeszcze jednego projektu'
  const ok = kind === 'notes' ? 'Dodano miejsce na arkusz' : kind === 'masters' ? 'Dodano 1 master na tydzień' : kind === 'tracks' ? 'Dodano 1 ścieżkę w każdym projekcie' : 'Dodano miejsce w chmurze na kolejny projekt'
  const text = kind === 'tracks' ? 'Moneta zostanie pobrana od razu. Dodatkowa ścieżka działa na stałe we wszystkich Twoich projektach.' : kind === 'cloud_projects' ? 'Moneta zostanie pobrana od razu, a miejsce zostaje na koncie na stałe.' : kind === 'masters' ? 'Moneta zostanie pobrana od razu. Tygodniowy limit masterów na Twoim koncie rośnie o 1 na stałe – co tydzień możesz zrobić o jeden master więcej, w dowolnym projekcie.' : 'Moneta zostanie pobrana od razu, a miejsce zostaje w projekcie na stałe.'
  return (
    <button className="btn sm" disabled={busy} onClick={async () => {
      if (!(await ask({ title: `${q}?`, text, ok: `Dokup za ${cost} ${monety(cost)}`, coins: cost }))) return
      setBusy(true)
      try { if (kind === 'cloud_projects') await buyCloudProjectSlot(); else if (kind === 'tracks') await buyTrackSlots(); else await buyProjectSlot(projectId, kind); toast(ok); onDone() }
      catch (e) { toast(errText(e), true) } finally { setBusy(false) }
    }}>{busy ? <Loader2 size={16} className="spin" /> : <span className="coin-dot" style={{ width: 16, height: 16, fontSize: 9 }}>B</span>}+1 za {cost} {monety(cost)}</button>
  )
}

type NotesApi = ReturnType<typeof useNotes>

// Karta „Tekst” na ekranie projektu.
export function LyricsCard({ projectId, api, activeId, setActiveId, onOpen }: { projectId: string; api: NotesApi; activeId: string | null; setActiveId: (id: string) => void; onOpen: () => void }) {
  const { notes, limits, bodyOf, edit, add, remove, rename, reloadLimits } = api
  const free = useFree(), nav = useNavigate()
  const active = notes?.find((n) => n.id === activeId) ?? notes?.[0] ?? null
  const full = !!limits && (notes?.length ?? 0) >= limits.notes
  const body = active ? bodyOf(active) : ''
  return (
    <section className="card stage">
      <div className="stage-head">
        <h2>Tekst</h2>
        {limits && <span className="small muted">{notes?.length ?? 0}/{limits.notes}</span>}
        {active && <button className="icon-btn" onClick={onOpen} aria-label="Pełny ekran"><Maximize2 size={18} /></button>}
      </div>
      <div className="note-tabs">
        {notes?.map((n) => (
          <button key={n.id} className={'note-tab' + (n.id === active?.id ? ' on' : '')} onClick={() => setActiveId(n.id)}
            onDoubleClick={async () => { const t = await askText({ title: 'Zmień nazwę arkusza', value: n.title }); if (t) void rename(n, t) }}>{n.title}</button>
        ))}
        {!full && <button className="note-tab add" onClick={async () => { const n = await add(); if (n) setActiveId(n.id) }} aria-label="Nowy arkusz"><Plus size={16} />{notes?.length ? '' : 'Nowy arkusz'}</button>}
      </div>
      {full && <div className="row small muted" style={{ margin: '8px 0' }}><Lock size={14} /><span className="grow">Limit arkuszy w tym projekcie.</span>
        {free ? <button className="btn sm" onClick={() => nav(planPath(projectId))}>Zobacz plan</button> : <BuySlot projectId={projectId} kind="notes" cost={limits!.slotCost} onDone={reloadLimits} />}</div>}
      {active ? (
        <>
          <textarea className="input note-area" value={body} maxLength={NOTE_CHARS} placeholder="Wpisz albo wklej tekst zwrotek i refrenu…"
            onChange={(e) => edit(active.id, e.target.value)} />
          <div className="row small dim" style={{ marginTop: 6 }}>
            <span className="grow">{body.length}/{NOTE_CHARS} znaków</span>
            <button className="small" onClick={async () => { const t = await askText({ title: 'Zmień nazwę arkusza', value: active.title }); if (t) void rename(active, t) }}>Zmień nazwę</button>
            <button className="icon-btn" onClick={async () => { if (await ask({ title: `Usunąć arkusz „${active.title}”?`, text: 'Tekstu nie da się odzyskać.', ok: 'Usuń', danger: true })) void remove(active) }} aria-label="Usuń arkusz"><Trash2 size={16} /></button>
          </div>
        </>
      ) : notes && <p className="muted small" style={{ margin: 0 }}>Dodaj arkusz z tekstem – przy nagrywaniu otworzy się na pełnym ekranie.</p>}
    </section>
  )
}

// ---------- pełnoekranowy notatnik ----------
export interface PrompterProps {
  api: NotesApi
  activeId: string | null
  setActiveId: (id: string) => void
  recState: 'idle' | 'count' | 'on' | 'saving'
  count: number
  recT: number
  level: number
  playing: boolean
  canRecord: boolean
  canPlay: boolean
  onRecord: () => void
  onStop: () => void
  onPlay: () => void
  onClose: () => void
}

export function Prompter(p: PrompterProps) {
  const { api, activeId, setActiveId, recState } = p
  const { notes, bodyOf, edit } = api
  const active = notes?.find((n) => n.id === activeId) ?? notes?.[0] ?? null
  const body = active ? bodyOf(active) : ''
  const box = useRef<HTMLTextAreaElement>(null)

  // rozmiar tekstu: szczypanie dwoma palcami albo przyciski A−/A+
  const [font, setFont] = useState(() => Math.min(FONT_MAX, Math.max(FONT_MIN, Number(localStorage.getItem(LS_FONT)) || 26)))
  const fontRef = useRef(font); fontRef.current = font
  useEffect(() => localStorage.setItem(LS_FONT, String(Math.round(font))), [font])
  useEffect(() => {
    const el = box.current; if (!el) return
    let start = 0, base = font
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
    const ts = (e: TouchEvent) => { if (e.touches.length === 2) { start = dist(e.touches); base = fontRef.current } }
    const tm = (e: TouchEvent) => {
      if (e.touches.length !== 2 || !start) return
      e.preventDefault()
      setFont(Math.min(FONT_MAX, Math.max(FONT_MIN, base * (dist(e.touches) / start))))
    }
    const te = (e: TouchEvent) => { if (e.touches.length < 2) start = 0 }
    el.addEventListener('touchstart', ts, { passive: true })
    el.addEventListener('touchmove', tm, { passive: false })
    el.addEventListener('touchend', te, { passive: true })
    return () => { el.removeEventListener('touchstart', ts); el.removeEventListener('touchmove', tm); el.removeEventListener('touchend', te) }
  }, [active?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // przewijanie: ręczne albo powolne automatyczne (działa w trakcie nagrywania i odsłuchu)
  const [auto, setAuto] = useState(() => localStorage.getItem(LS_SCROLL) === 'auto')
  const [speed, setSpeed] = useState(() => Number(localStorage.getItem(LS_SPEED)) || 4) // 1–10
  useEffect(() => { localStorage.setItem(LS_SCROLL, auto ? 'auto' : 'manual'); localStorage.setItem(LS_SPEED, String(speed)) }, [auto, speed])
  const [paused, setPaused] = useState(false)
  const touchUntil = useRef(0)
  const running = auto && !paused && (recState === 'on' || p.playing)
  useEffect(() => {
    const el = box.current
    if (!running || !el) return
    let raf = 0, last = performance.now(), pos = el.scrollTop
    const tick = (t: number) => {
      const dt = Math.min(0.1, (t - last) / 1000); last = t
      if (t < touchUntil.current) pos = el.scrollTop // palec na tekście: przejmij pozycję, potem jedź dalej od niej
      else { pos += dt * speed * 9 * (fontRef.current / 26); el.scrollTop = pos }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [running, speed])
  // na start nagrywania/odsłuchu przewiń na początek tylko, gdy tekst jest już na końcu
  useEffect(() => { const el = box.current; if (el && (recState === 'on' || p.playing) && el.scrollTop + el.clientHeight >= el.scrollHeight - 4) el.scrollTop = 0 }, [recState, p.playing])

  const recording = recState === 'on' || recState === 'count'
  return (
    <div className="prompter">
      <div className="prompter-bar">
        <button className={'pr-btn rec' + (recording ? ' on' : '')} disabled={!p.canRecord && !recording || recState === 'saving'}
          onClick={recording ? p.onStop : p.onRecord} aria-label={recording ? 'Zatrzymaj nagrywanie' : 'Nagrywaj'}><span className="core" /></button>
        <button className="pr-btn" disabled={!p.canPlay || recording} onClick={p.onPlay} aria-label={p.playing ? 'Pauza' : 'Odtwórz'}>{p.playing ? <Pause size={20} /> : <Play size={20} style={{ marginLeft: 2 }} />}</button>
        <button className="pr-btn" disabled={!recording && !p.playing} onClick={p.onStop} aria-label="Stop"><Square size={18} /></button>
        <div className="grow center pr-time">
          {recState === 'saving' ? 'Zapisuję…' : recState === 'count' ? 'Za chwilę…' : fmtTime(p.recT)}
          <div className="meter" style={{ marginTop: 4, height: 4 }}><div style={{ width: `${p.level * 100}%` }} /></div>
        </div>
        <button className="pr-btn" onClick={p.onClose} aria-label="Zwiń notatnik"><Minimize2 size={18} /></button>
      </div>

      <div className="prompter-tools">
        {notes && notes.length > 1 && <select className="input" style={{ padding: '6px 8px', maxWidth: 130 }} value={active?.id} onChange={(e) => setActiveId(e.target.value)}>
          {notes.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
        </select>}
        <button className="pr-chip" onClick={() => setFont((f) => Math.max(FONT_MIN, f - 4))} aria-label="Mniejszy tekst"><Minus size={14} />A</button>
        <button className="pr-chip" onClick={() => setFont((f) => Math.min(FONT_MAX, f + 4))} aria-label="Większy tekst"><Plus size={14} />A</button>
        <div className="seg" style={{ padding: 2 }}>
          <button className={!auto ? 'on' : ''} style={{ padding: '6px 10px' }} onClick={() => setAuto(false)}>Ręcznie</button>
          <button className={auto ? 'on' : ''} style={{ padding: '6px 10px' }} onClick={() => { setAuto(true); setPaused(false) }}>Auto</button>
        </div>
        {auto && <>
          <input type="range" min={1} max={10} step={1} value={speed} onChange={(e) => setSpeed(+e.target.value)} aria-label="Prędkość przewijania" style={{ flex: 1, minWidth: 80 }} />
          <span className="small muted" style={{ minWidth: 16 }}>{speed}</span>
          <button className="pr-chip" onClick={() => setPaused((v) => !v)} aria-label={paused ? 'Wznów przewijanie' : 'Wstrzymaj przewijanie'}>{paused ? <Play size={14} /> : <Pause size={14} />}</button>
        </>}
      </div>

      {active ? (
        <textarea ref={box} className="prompter-text" style={{ fontSize: font }} value={body} maxLength={NOTE_CHARS}
          readOnly={recording} placeholder="Wpisz tekst utworu…"
          onTouchStart={() => { touchUntil.current = performance.now() + 1500 }} onTouchMove={() => { touchUntil.current = performance.now() + 1500 }}
          onWheel={() => { touchUntil.current = performance.now() + 1500 }}
          onChange={(e) => edit(active.id, e.target.value)} />
      ) : <div className="empty" style={{ flex: 1 }}>Ten projekt nie ma jeszcze tekstu. Zwiń notatnik i dodaj arkusz w karcie „Tekst”.</div>}

      {recState === 'count' && p.count > 0 && <div className="countdown" aria-live="assertive">{p.count}</div>}
    </div>
  )
}

// Odmiana „moneta” po liczbie w bierniku: 1 monetę, 2–4 monety, 5+ monet.
function monety(n: number) { const d = n % 10, t = n % 100; return n === 1 ? 'monetę' : d >= 2 && d <= 4 && (t < 12 || t > 14) ? 'monety' : 'monet' }
