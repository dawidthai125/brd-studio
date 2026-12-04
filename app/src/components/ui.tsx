import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { ChevronLeft, FolderOpen, Music2, Plus, UserRound, Disc3 } from 'lucide-react'
import { GLYPH, GLYPH_VIEWBOX } from './glyph'
import { getBalance, onChange, createProject } from '../lib/api'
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
  const show = useCallback((text: string, err?: boolean) => { setT({ text, err }); setTimeout(() => setT(null), 3200) }, [])
  return <ToastCtx.Provider value={show}>{children}{t && <div className={'toast' + (t.err ? ' err' : '')}>{t.text}</div>}</ToastCtx.Provider>
}
export const useToast = () => useContext(ToastCtx)
// Komunikaty serwera logowania (Supabase Auth) przychodzą po angielsku – pokazuj je po polsku.
const PL: [RegExp, string][] = [
  [/invalid login credentials/i, 'Zły e-mail lub hasło.'],
  [/user already registered|already been registered/i, 'Konto z tym e-mailem już istnieje – zaloguj się.'],
  [/email not confirmed/i, 'Potwierdź e-mail – kliknij link, który wysłaliśmy na Twoją skrzynkę.'],
  [/token has expired|otp.*(expired|invalid)|invalid.*(token|otp)/i, 'Link wygasł albo był już użyty. Wyślij nowy link.'],
  [/password should be at least/i, 'Hasło musi mieć co najmniej 8 znaków.'],
  [/(unable to validate email|invalid format|email address .* is invalid)/i, 'Nieprawidłowy adres e-mail.'],
  [/email rate limit/i, 'Wysłaliśmy już dużo maili. Spróbuj ponownie za godzinę.'],
  [/rate limit|too many requests/i, 'Za dużo prób. Odczekaj kilka minut i spróbuj ponownie.'],
  [/failed to fetch|network ?error|load failed/i, 'Brak połączenia z internetem.'],
]
export const errText = (e: unknown) => {
  if (!(e instanceof Error)) return 'Coś poszło nie tak'
  // „For security purposes, you can only request this after 42 seconds.”
  const sec = /for security purposes.*?(\d+)\s*second/i.exec(e.message)
  if (sec) return `Za dużo prób. Spróbuj ponownie za ${sec[1]} s.`
  if (/for security purposes/i.test(e.message)) return 'Za dużo prób. Spróbuj ponownie za minutę.'
  return PL.find(([re]) => re.test(e.message))?.[1] ?? e.message
}

// ---------- elementy ----------
export function CoinChip() {
  const [bal] = useData(getBalance)
  const nav = useNavigate()
  return (
    <button className="coins" onClick={() => nav('/konto')} aria-label="BRD Coins">
      <span className="coin-dot">B</span>{bal ?? '–'}
    </button>
  )
}

export function TopBar({ title, back, backTo, right }: { title: string; back?: boolean; backTo?: string; right?: ReactNode }) {
  const nav = useNavigate()
  return (
    <div className="topbar">
      {back && <button className="back" onClick={() => (backTo ? nav(backTo, { replace: true }) : nav(-1))} aria-label="Wstecz"><ChevronLeft size={22} /></button>}
      {back ? <div className="title-sm">{title}</div> : <h1>{title}</h1>}
      {right ?? (BEAT_GEN ? <CoinChip /> : null)}
    </div>
  )
}

export function DemoBanner() {
  return DEMO ? <div className="demo-banner">Tryb demo – dane tylko na tym urządzeniu, {BEAT_GEN ? 'płatności i generowanie symulowane.' : 'płatności symulowane.'}</div> : null
}

export function Switch({ on, onChange: set, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <button className={'switch' + (on ? ' on' : '')} onClick={() => !disabled && set(!on)} role="switch" aria-checked={on} style={disabled ? { opacity: 0.4 } : undefined} />
}

export function Sheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  if (!open) return null
  return <div className="sheet-bg" onClick={onClose}><div className="sheet" onClick={(e) => e.stopPropagation()}><div className="grip" />{children}</div></div>
}

export function Wave({ data, progress = 0, height = 64 }: { data: number[] | null; progress?: number; height?: number }) {
  const bars = data ?? Array.from({ length: 60 }, () => 0.08)
  return (
    <div className="wave" style={{ height }}>
      {bars.map((v, i) => <i key={i} className={i / bars.length < progress ? 'on' : ''} style={{ height: `${Math.max(4, v * 100)}%` }} />)}
    </div>
  )
}

export function TabBar() {
  const nav = useNavigate()
  const toast = useToast()
  const newProject = async () => {
    try { const p = await createProject('Nowy numer'); nav(`/p/${p.id}`) } catch (e) { toast(errText(e), true) }
  }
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
