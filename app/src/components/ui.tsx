import { createContext, useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { ChevronLeft, FolderOpen, Music2, Plus, UserRound, Disc3 } from 'lucide-react'
import { GLYPH, GLYPH_VIEWBOX } from './glyph'
import { getBalance, listProjects, onChange, createProject, type Project } from '../lib/api'
import { planPath, useFree } from './free'
import { DEMO, BEAT_GEN } from '../lib/supabase'

// ---------- logo ----------
export function LogoIcon({ size = 40, radius }: { size?: number; radius?: number }) {
  return (
    <span style={{ width: size, height: size, borderRadius: radius ?? size * 0.24, background: 'var(--grad)', display: 'grid', placeItems: 'center', flex: 'none' }}>
      <svg viewBox={GLYPH_VIEWBOX} width={size * 0.56} height={size * 0.56} fill="#fff" dangerouslySetInnerHTML={{ __html: GLYPH }} />
    </span>
  )
}
export function Wordmark({ size = 20 }: { size?: number }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: size * 0.5 }}>
      <LogoIcon size={size * 1.6} />
      <span style={{ fontSize: size, fontWeight: 850, letterSpacing: '-0.02em' }}>
        BRD <span style={{ fontWeight: 500, letterSpacing: '0.18em', color: 'var(--muted)', fontSize: size * 0.72 }}>STUDIO</span>
      </span>
    </span>
  )
}

// ---------- dane odświeżane po zmianach ----------
export function useData<T>(fn: () => Promise<T>, deps: unknown[] = []): [T | undefined, () => void, boolean] {
  const [v, setV] = useState<T>()
  const [loading, setLoading] = useState(true)
  const run = useCallback(() => { fn().then((r) => { setV(r); setLoading(false) }).catch(() => setLoading(false)) }, deps) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { run(); return onChange(run) }, [run])
  return [v, run, loading]
}

// ---------- komunikaty ----------
type Toast = { text: string; err?: boolean } | null
const ToastCtx = createContext<(text: string, err?: boolean) => void>(() => {})
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<Toast>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Nowy komunikat ma własny czas (wcześniej gasił go zegar poprzedniego), a długi zostaje dłużej.
  const show = useCallback((text: string, err?: boolean) => { clearTimeout(timer.current); setT({ text, err }); timer.current = setTimeout(() => setT(null), Math.min(8000, Math.max(3200, text.length * 55))) }, [])
  return <ToastCtx.Provider value={show}>{children}{t && <div className={'toast' + (t.err ? ' err' : '')}>{t.text}</div>}<AskHost /></ToastCtx.Provider>
}

// ---------- okno potwierdzenia (własne, po polsku – zamiast systemowego confirm z angielskimi przyciskami) ----------
type Ask = { title: string; text?: string; ok?: string; cancel?: string; danger?: boolean; coins?: number }
type AskReq = Ask & { input?: { value: string; max: number; label?: string }; resolve: (v: boolean, text?: string) => void }
let pushAsk: ((a: AskReq) => void) | null = null
export const ask = (a: Ask) => new Promise<boolean>((resolve) => { if (pushAsk) pushAsk({ ...a, resolve }); else resolve(window.confirm(a.title)) })
// Pole tekstowe w tym samym oknie (zamiast systemowego prompt z CANCEL/OK). Zwraca przyciętą nazwę albo null.
export const askText = (a: Ask & { value?: string; max?: number; label?: string }) => new Promise<string | null>((resolve) => {
  const fin = (ok: boolean, t?: string) => { const v = (t ?? '').trim().slice(0, a.max ?? 120); resolve(ok && v ? v : null) }
  if (pushAsk) pushAsk({ ok: 'Zapisz', ...a, input: { value: a.value ?? '', max: a.max ?? 120, label: a.label }, resolve: fin })
  else fin(true, window.prompt(a.title, a.value) ?? '')
})
function AskHost() {
  const [q, setQ] = useState<AskReq | null>(null)
  const [bal, setBal] = useState<number | null>(null)
  const [text, setText] = useState('')
  useEffect(() => { pushAsk = (a) => { setBal(null); setText(a.input?.value ?? ''); setQ(a); if (a.coins) getBalance().then(setBal).catch(() => undefined) }; return () => { pushAsk = null } }, [])
  if (!q) return null
  const done = (v: boolean) => { q.resolve(v, text); setQ(null) }
  const short = q.coins != null && bal != null && bal < q.coins
  const empty = !!q.input && !text.trim()
  return (
    <div className="sheet-bg" onClick={() => done(false)} role="dialog" aria-modal="true" aria-label={q.title}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="grip" />
        <h3 style={{ margin: '4px 0 8px', fontSize: 19 }}>{q.title}</h3>
        {q.text && <p className="dim" style={{ margin: '0 0 12px' }}>{q.text}</p>}
        {q.input && (
          <form onSubmit={(e) => { e.preventDefault(); if (!empty) done(true) }} style={{ margin: '0 0 14px' }}>
            <input className="input" autoFocus value={text} maxLength={q.input.max} aria-label={q.input.label ?? q.title}
              onChange={(e) => setText(e.target.value)} onFocus={(e) => e.currentTarget.select()} enterKeyHint="done" />
          </form>
        )}
        {q.coins != null && (
          <p className="dim small" style={{ margin: '0 0 14px', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="coin-dot" style={{ width: 18, height: 18, fontSize: 10 }}>B</span>
            Koszt: {q.coins} BRD Coin · Masz: {bal ?? '…'}{short ? ' – za mało monet' : ''}
          </p>
        )}
        <div style={{ display: 'grid', gap: 10 }}>
          <button className={'btn block ' + (q.danger ? 'danger' : 'primary')} disabled={short || empty} onClick={() => done(true)}>{q.ok ?? 'Tak'}</button>
          <button className="btn block" onClick={() => done(false)}>{q.cancel ?? 'Anuluj'}</button>
        </div>
      </div>
    </div>
  )
}
export const useToast = () => useContext(ToastCtx)
// Komunikaty serwera logowania (Supabase Auth) przychodzą po angielsku – pokazuj je po polsku.
const PL: [RegExp, string][] = [
  [/invalid login credentials/i, 'Zły e-mail lub hasło.'],
  [/user already registered|already been registered/i, 'Konto z tym e-mailem już istnieje – zaloguj się.'],
  [/email not confirmed/i, 'Potwierdź e-mail – kliknij link, który wysłaliśmy na Twoją skrzynkę.'],
  [/token has expired|otp.*(expired|invalid)|invalid.*(token|otp)/i, 'Kod albo link wygasł lub jest błędny. Wyślij nowy.'],
  [/new password should be different/i, 'Nowe hasło musi być inne niż poprzednie.'],
  [/password should be at least/i, 'Hasło musi mieć co najmniej 8 znaków.'],
  [/(unable to validate email|invalid format|email address .* is invalid)/i, 'Nieprawidłowy adres e-mail.'],
  [/email rate limit/i, 'Wysłaliśmy już dużo maili. Spróbuj ponownie za godzinę.'],
  [/rate limit|too many requests/i, 'Za dużo prób. Odczekaj kilka minut i spróbuj ponownie.'],
  [/failed to fetch|network ?error|load failed/i, 'Brak połączenia z internetem.'],
  [/permission denied|row-level security|42501/i, 'Serwer odmówił zapisu (brak uprawnień). Spróbuj później albo napisz do nas.'],
  // Zapis pliku odrzucony przez limit miejsca w chmurze albo brak aktywnej subskrypcji (Storage nie podaje szczegółów).
  [/database error, code: P0001|storage_quota_exceeded/i, 'Nie udało się zapisać w chmurze: brak miejsca (limit konta) albo subskrypcja nieaktywna. Usuń stare pliki albo sprawdź subskrypcję.'],
  [/no_subscription/i, 'To działa w planie BRD Studio. Twoja subskrypcja jest nieaktywna.'],
  [/limit_projects|limit_assets/i, 'Osiągnięto limit projektów lub plików na koncie. Usuń niepotrzebne i spróbuj ponownie.'],
]
// Błędy bazy (Supabase PostgrestError) to zwykłe obiekty { message, code }, nie Error – też pokaż ich treść.
export const errText = (e: unknown) => {
  const msg = e instanceof Error ? e.message
    : (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') ? [(e as { message: string }).message, (e as { code?: string }).code].filter(Boolean).join(' ')
    : ''
  if (!msg) return 'Coś poszło nie tak'
  // „For security purposes, you can only request this after 42 seconds.”
  const sec = /for security purposes.*?(\d+)\s*second/i.exec(msg)
  if (sec) return `Za dużo prób. Spróbuj ponownie za ${sec[1]} s.`
  if (/for security purposes/i.test(msg)) return 'Za dużo prób. Spróbuj ponownie za minutę.'
  return PL.find(([re]) => re.test(msg))?.[1] ?? msg
}

// ---------- elementy ----------
export function CoinChip() {
  const [bal] = useData(getBalance)
  const nav = useNavigate()
  if (useFree()) return <button className="btn sm primary" onClick={() => nav(planPath())}>Zobacz plan</button>
  return (
    <button className="coins" onClick={() => nav('/konto')} aria-label="BRD Coins">
      <span className="coin-dot">B</span>{bal ?? '–'}
    </button>
  )
}

// onBack: ekran sam obsługuje „Wstecz” (np. trwa nagrywanie); systemowy Wstecz na Androidzie też trafia tutaj (data-guard).
export function TopBar({ title, back, backTo, right, onBack }: { title: string; back?: boolean; backTo?: string; right?: ReactNode; onBack?: () => void }) {
  const nav = useNavigate()
  return (
    <div className="topbar">
      {back && <button className="back" data-guard={onBack ? '1' : undefined} onClick={() => (onBack ? onBack() : backTo ? nav(backTo, { replace: true }) : nav(-1))} aria-label="Wstecz"><ChevronLeft size={22} /></button>}
      {back ? <div className="title-sm">{title}</div> : <h1>{title}</h1>}
      {right ?? <CoinChip />}
    </div>
  )
}

export function DemoBanner() {
  return <>
    <OfflineBanner />
    {DEMO && <div className="demo-banner">Tryb demo – dane tylko na tym urządzeniu, {BEAT_GEN ? 'płatności i generowanie symulowane.' : 'płatności symulowane.'}</div>}
  </>
}
// Bez internetu: ekrany pokazują dane z ostatniego połączenia; po powrocie sieci App odświeża je sam.
export function useOnline() {
  const [on, setOn] = useState(() => navigator.onLine)
  useEffect(() => {
    const up = () => setOn(true), down = () => setOn(false)
    window.addEventListener('online', up); window.addEventListener('offline', down)
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down) }
  }, [])
  return on
}
export function OfflineBanner() {
  return useOnline() ? null : <div className="demo-banner">Brak internetu – widzisz dane z ostatniego połączenia. Nagrania w telefonie działają, zakupy i chmura wrócą z siecią.</div>
}

export function Switch({ on, onChange: set, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <button className={'switch' + (on ? ' on' : '')} onClick={() => !disabled && set(!on)} role="switch" aria-checked={on} style={disabled ? { opacity: 0.4 } : undefined} />
}

export function Sheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  if (!open) return null
  return <div className="sheet-bg" onClick={onClose}><div className="sheet" onClick={(e) => e.stopPropagation()}><div className="grip" />{children}</div></div>
}

// onSeek: dotknięcie fali przenosi w to miejsce (0–1); dur = długość w sekundach, do strzałek i opisu dla czytnika ekranu.
export function Wave({ data, progress = 0, height = 64, onSeek, dur = 0 }: { data: number[] | null; progress?: number; height?: number; onSeek?: (p: number) => void; dur?: number }) {
  const bars = data ?? Array.from({ length: 60 }, () => 0.08)
  const at = Math.round(progress * dur)
  const seek = onSeek && dur ? {
    role: 'slider', tabIndex: 0, 'aria-label': 'Miejsce w utworze', 'aria-valuemin': 0, 'aria-valuemax': Math.round(dur), 'aria-valuenow': at,
    'aria-valuetext': `${Math.floor(at / 60)} min ${at % 60} s`,
    onClick: (e: MouseEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); onSeek(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))) },
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      const d = e.key === 'ArrowRight' ? 5 : e.key === 'ArrowLeft' ? -5 : 0
      if (d) { e.preventDefault(); onSeek(Math.min(1, Math.max(0, progress + d / dur))) }
    },
  } : {}
  return (
    <div className={'wave' + (onSeek && dur ? ' seek' : '')} style={{ height }} {...seek}>
      {bars.map((v, i) => <i key={i} className={i / bars.length < progress ? 'on' : ''} style={{ height: `${Math.max(4, v * 100)}%` }} />)}
    </div>
  )
}

// Nowy projekt: najpierw nazwa (lista samych „Nowy numer” była nie do odróżnienia). Anulowanie = nic nie powstaje.
export async function newSong(suggest?: string): Promise<Project | null> {
  const nums = suggest ? [] : (await listProjects().catch(() => [])).map((p) => Number(/^Numer (\d+)$/.exec(p.title)?.[1] ?? 0))
  const title = await askText({ title: 'Jak nazwać numer?', text: 'Nazwę zmienisz później w menu projektu.', value: suggest ?? `Numer ${Math.max(0, ...nums) + 1}`, max: 120, ok: 'Utwórz' })
  return title ? createProject(title) : null
}
// „+” i „Nowy projekt”: w darmowym utworze prowadzi do katalogu, a gdy utwór już jest – do planu.
export function useNewProject() {
  const nav = useNavigate(), toast = useToast(), free = useFree()
  return async () => {
    if (free) { nav(free.projectId ? planPath() : '/katalog'); return }
    try { const p = await newSong(); if (p) nav(`/p/${p.id}`) } catch (e) { toast(errText(e), true) }
  }
}

export function TabBar() {
  const newProject = useNewProject()
  const cls = ({ isActive }: { isActive: boolean }) => 'tab' + (isActive ? ' on' : '')
  return (
    <nav className="tabbar">
      <NavLink to="/" end className={cls}><FolderOpen size={22} />Projekty</NavLink>
      <NavLink to="/katalog" className={cls}><Disc3 size={22} />Katalog</NavLink>
      <button className="tab-fab" onClick={newProject} aria-label="Nowy projekt"><Plus size={28} strokeWidth={2.6} /></button>
      <NavLink to="/bity" className={cls}><Music2 size={22} />Moje bity</NavLink>
      <NavLink to="/konto" className={cls}><UserRound size={22} />Konto</NavLink>
    </nav>
  )
}
