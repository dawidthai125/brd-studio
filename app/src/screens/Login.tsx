import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Mail } from 'lucide-react'
import { resendConfirmation, sendPasswordReset, setNewPassword, signInEmail, signInProvider, startDemo } from '../lib/api'
import { DEMO } from '../lib/supabase'
import { APPLE_AVAILABLE, GOOGLE_AVAILABLE, LoginCancelled } from '../lib/social'
import { errText, useToast } from '../components/ui'

const Apple = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M16.37 12.6c-.02-2.3 1.88-3.4 1.96-3.46-1.07-1.56-2.73-1.78-3.32-1.8-1.41-.14-2.76.83-3.48.83-.72 0-1.82-.81-3-.79-1.54.02-2.97.9-3.76 2.28-1.6 2.78-.41 6.9 1.15 9.16.76 1.1 1.67 2.34 2.86 2.3 1.15-.05 1.58-.74 2.97-.74 1.38 0 1.77.74 2.98.72 1.23-.02 2.01-1.12 2.77-2.23.87-1.28 1.23-2.52 1.25-2.58-.03-.01-2.4-.92-2.38-3.69zM14.1 5.86c.63-.77 1.06-1.83.94-2.89-.91.04-2.02.61-2.67 1.37-.58.68-1.1 1.76-.96 2.8 1.02.08 2.06-.52 2.69-1.28z"/></svg>
)
const Google = () => (
  <svg width="20" height="20" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.5 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h5.9a5.05 5.05 0 0 1-2.2 3.3v2.75h3.55c2.08-1.92 3.25-4.74 3.25-8.08z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.56-2.75c-.98.66-2.24 1.06-3.72 1.06-2.86 0-5.29-1.93-6.15-4.53H2.18v2.84A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.85 14.12a6.6 6.6 0 0 1 0-4.24V7.04H2.18a11 11 0 0 0 0 9.92l3.67-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.2 1.64l3.15-3.15A10.96 10.96 0 0 0 12 1 11 11 0 0 0 2.18 7.04l3.67 2.84C6.71 7.31 9.14 5.38 12 5.38z"/></svg>
)

export default function Login() {
  const toast = useToast()
  useEffect(() => {
    if (sessionStorage.getItem('brd-konto-usuniete')) { sessionStorage.removeItem('brd-konto-usuniete'); toast('Konto i wszystkie Twoje dane zostały usunięte.') }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [mode, setMode] = useState<'start' | 'email' | 'code' | 'reset'>('start')
  const [resetSent, setResetSent] = useState(false)
  const [code, setCode] = useState('')
  const [register, setRegister] = useState(false)
  const [email, setEmail] = useState('')
  const [pass, setPass] = useState('')
  const [busy, setBusy] = useState(false)

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try { await fn() } catch (e) {
      if (e instanceof LoginCancelled) return
      toast(errText(e), true)
      if (/email not confirmed/i.test(String((e as Error)?.message))) setMode('code')
    } finally { setBusy(false) }
  }

  return (
    <div className="hero">
      <img src="./logo.svg" className="hero-logo" alt="BRD Studio" />
      <h1>Nagraj.<br />Zmiksuj.<br /><span className="grad-text">Wydaj.</span></h1>
      <p className="muted" style={{ margin: 0, fontSize: 17 }}>Studio w telefonie: bit, wokal, miks i master w kilka minut.</p>
      <div style={{ flex: 1, minHeight: 32 }} />

      {mode === 'start' ? (
        <div className="stack">
          {(APPLE_AVAILABLE || DEMO) && <button className="btn white block" disabled={busy} onClick={() => run(() => signInProvider('apple'))}><Apple />Kontynuuj z Apple</button>}
          {(GOOGLE_AVAILABLE || DEMO) && <button className="btn block" disabled={busy} onClick={() => run(() => signInProvider('google'))}><Google />Kontynuuj z Google</button>}
          <button className="btn ghost block" onClick={() => setMode('email')}><Mail size={18} />Użyj e-maila</button>
          {DEMO && <button className="btn ghost block small" onClick={() => run(startDemo)}>Wejdź w trybie demo</button>}
        </div>
      ) : mode === 'code' ? (
        <div className="card">
          <p style={{ marginTop: 0 }}><b>Potwierdź e-mail</b></p>
          <p className="small muted">Wysłaliśmy link na <b>{email}</b>. Kliknij go (otworzy się strona „E-mail potwierdzony”), wróć tutaj i zaloguj się. Link jest ważny przez godzinę – sprawdź też folder Spam.</p>
          <div className="spacer" />
          <button className="btn primary block" disabled={busy} onClick={() => void run(async () => { await signInEmail(email, pass, false) })}>Potwierdziłem – zaloguj</button>
          <button className="btn ghost block" disabled={busy} onClick={() => void run(async () => { await resendConfirmation(email); toast('Wysłaliśmy nowy link.') })}>Wyślij link ponownie</button>
          <button className="btn ghost block" onClick={() => setMode('email')}>Wróć</button>
        </div>
      ) : mode === 'reset' ? (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          if (!resetSent) { await sendPasswordReset(email); setResetSent(true); toast('Wysłaliśmy kod na e-mail.'); return }
          await setNewPassword(email, code, pass); toast('Hasło zmienione – jesteś zalogowany.')
        }) }}>
          <p style={{ marginTop: 0 }}><b>Nie pamiętam hasła</b></p>
          {!resetSent ? <>
            <p className="small muted">Podaj e-mail konta. Wyślemy na niego kod do ustawienia nowego hasła.</p>
            <label className="field"><span>E-mail</span><input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          </> : <>
            <p className="small muted">Wpisz kod z maila wysłanego na <b>{email}</b> (ważny godzinę, sprawdź też Spam) i nowe hasło.</p>
            <label className="field"><span>Kod z maila</span><input className="input" inputMode="numeric" autoComplete="one-time-code" required minLength={6} maxLength={12} value={code} onChange={(e) => setCode(e.target.value)} /></label>
            <label className="field"><span>Nowe hasło</span><input className="input" type="password" autoComplete="new-password" minLength={8} required value={pass} onChange={(e) => setPass(e.target.value)} /></label>
          </>}
          <div className="spacer" />
          <button className="btn primary block" disabled={busy}>{resetSent ? 'Ustaw nowe hasło' : 'Wyślij kod'}</button>
          {resetSent && <button type="button" className="btn ghost block" disabled={busy} onClick={() => void run(async () => { await sendPasswordReset(email); toast('Wysłaliśmy nowy kod.') })}>Wyślij kod ponownie</button>}
          <button type="button" className="btn ghost block" onClick={() => { setMode('email'); setResetSent(false); setCode('') }}>Wróć</button>
        </form>
      ) : (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          if (await signInEmail(email, pass, register)) { toast('Konto założone – potwierdź e-mail linkiem z maila.'); setRegister(false); setMode('code') }
        }) }}>
          <div className="seg">
            <button type="button" className={!register ? 'on' : ''} onClick={() => setRegister(false)}>Logowanie</button>
            <button type="button" className={register ? 'on' : ''} onClick={() => setRegister(true)}>Nowe konto</button>
          </div>
          <label className="field"><span>E-mail</span><input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="field"><span>Hasło</span><input className="input" type="password" autoComplete={register ? 'new-password' : 'current-password'} minLength={8} required value={pass} onChange={(e) => setPass(e.target.value)} /></label>
          <div className="spacer" />
          <button className="btn primary block" disabled={busy}>{register ? 'Załóż konto' : 'Zaloguj się'}</button>
          {!register && <button type="button" className="btn ghost block small" onClick={() => { setPass(''); setResetSent(false); setCode(''); setMode('reset') }}>Nie pamiętam hasła</button>}
          <button type="button" className="btn ghost block" onClick={() => setMode('start')}>Wróć</button>
        </form>
      )}
      <p className="dim small center" style={{ marginTop: 18 }}>Kontynuując akceptujesz <Link to="/regulamin" className="grad-text">Regulamin</Link> i <Link to="/prywatnosc" className="grad-text">Politykę prywatności</Link>.</p>
    </div>
  )
}
