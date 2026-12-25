import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom'
import './styles.css'
import { changed, currentUser, getFreeStatus, getSubscription, onAuth, onChange, OfflineError, BEAT_GEN, updateRequired, type FreeStatus, type Subscription } from './lib/api'
import { Capacitor } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import { initStore } from './lib/store'
import { TabBar, ToastProvider, LogoIcon } from './components/ui'
import { FreeCtx } from './components/free'
import { blockAudioCapture, onScreenRecording } from './lib/capture'
import { setOutputMuted } from './lib/audio'
import { BackButton } from './components/BackButton'
import { installErrorReporting } from './lib/report'
import { ErrorScreen } from './components/ErrorScreen'
import Login from './screens/Login'
import Paywall from './screens/Paywall'
import Projects from './screens/Projects'
import Beats from './screens/Beats'
import Generate from './screens/Generate'
import Catalog from './screens/Catalog'
import Studio from './screens/Studio'
import Account from './screens/Account'
import Legal from './screens/Legal'

type Gate = { state: 'loading' } | { state: 'out' } | { state: 'offline' } | { state: 'update' } | { state: 'in'; sub: Subscription; free: FreeStatus | null }

const PLATFORM = Capacitor.getPlatform()
const STORE_URL = PLATFORM === 'ios' ? 'https://apps.apple.com/app/id6843141099' : 'https://play.google.com/store/apps/details?id=pl.brdstudio.app'
async function mustUpdate(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  try { return await updateRequired(PLATFORM, Number((await CapApp.getInfo()).build) || 0) } catch { return false }
}

// Ekran planu: w darmowym utworze paywall ze strzałką „Wstecz”, po zakupie powrót tam, skąd ktoś przyszedł.
function Plan({ full }: { full: boolean }) {
  const from = useSearchParams()[0].get('from') ?? ''
  const back = from.startsWith('/p/') ? from : '/'
  return full ? <Navigate to={back} replace /> : <Paywall backTo={back} />
}

function App() {
  const [gate, setGate] = useState<Gate>({ state: 'loading' })
  const path = useLocation().pathname
  useEffect(() => {
    const check = async () => {
      try {
        if (await mustUpdate()) return setGate({ state: 'update' })
        const u = await currentUser()
        if (!u) return setGate({ state: 'out' })
        initStore(changed)
        const sub = await getSubscription()
        setGate({ state: 'in', sub, free: !sub.active && sub.status === 'none' ? await getFreeStatus() : null })
      } catch (e) {
        // Bez internetu nie pokazuj paywalla ani logowania – poczekaj na sieć.
        if (e instanceof OfflineError) setGate((g) => (g.state === 'in' ? g : { state: 'offline' }))
        else throw e
      }
    }
    void check()
    const a = onAuth(check), b = onChange(check)
    // po powrocie sieci odśwież wszystkie ekrany (useData) i bramkę – dane z pamięci zastąpią świeże
    const online = () => changed()
    window.addEventListener('online', online)
    return () => { a(); b(); window.removeEventListener('online', online) }
  }, [])

  // Darmowy utwór: konto bez subskrypcji, które jeszcze go nie zrobiło albo ma go w projektach.
  const free = gate.state === 'in' && !gate.sub.active && gate.free?.enabled && (!gate.free.used || gate.free.projectId) ? gate.free : null
  useEffect(() => { if (gate.state === 'in') blockAudioCapture(!!free) }, [gate.state, !!free]) // eslint-disable-line react-hooks/exhaustive-deps

  const [recorded, setRecorded] = useState(false)
  useEffect(() => onScreenRecording((on) => { setOutputMuted(on); setRecorded(on) }), [])

  // Regulamin i prywatność są dostępne zawsze, także przed zalogowaniem i na paywallu.
  if (path === '/regulamin' || path === '/prywatnosc') return <div className="app"><Legal /></div>
  if (gate.state === 'loading') return <div style={{ height: '100%', display: 'grid', placeItems: 'center' }}><LogoIcon size={72} /></div>
  if (gate.state === 'offline') return (
    <div className="app"><div className="hero" style={{ justifyContent: 'center', textAlign: 'center', alignItems: 'center' }}>
      <LogoIcon size={72} />
      <h2 style={{ margin: '24px 0 8px' }}>Brak internetu</h2>
      <p className="muted" style={{ margin: '0 0 20px' }}>Połącz się z siecią – BRD Studio wróci samo.</p>
      <button className="btn" onClick={() => changed()}>Spróbuj ponownie</button>
    </div></div>
  )
  if (gate.state === 'update') return (
    <div className="app"><div className="hero" style={{ justifyContent: 'center', textAlign: 'center', alignItems: 'center' }}>
      <LogoIcon size={72} />
      <h2 style={{ margin: '24px 0 8px' }}>Zaktualizuj BRD Studio</h2>
      <p className="muted" style={{ margin: '0 0 20px' }}>Ta wersja nie jest już obsługiwana. Pobierz najnowszą ze sklepu – Twoje projekty zostaną w telefonie.</p>
      <a className="btn" href={STORE_URL} target="_blank" rel="noreferrer">Otwórz sklep</a>
    </div></div>
  )
  if (gate.state === 'out') return <div className="app"><Login /></div>
  if (!gate.sub.active && !free) return <div className="app"><Paywall /></div>

  return (
    <FreeCtx.Provider value={free}><div className="app">
      {free && recorded && <div className="toast err" role="alert">Ekran jest nagrywany lub udostępniany, więc dźwięk darmowego utworu jest wyciszony. Wróci, gdy to wyłączysz.</div>}
      <Routes>
        <Route path="/" element={<><Projects /><TabBar /></>} />
        <Route path="/bity" element={<><Beats /><TabBar /></>} />
        <Route path="/katalog" element={<><Catalog /><TabBar /></>} />
        {BEAT_GEN && !free && <Route path="/generuj" element={<><Generate /><TabBar /></>} />}
        <Route path="/konto" element={<><Account /><TabBar /></>} />
        <Route path="/p/:id" element={<Studio />} />
        <Route path="/plan" element={<Plan full={!free} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div></FreeCtx.Provider>
  )
}

installErrorReporting()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HashRouter>
      <BackButton />
      <ErrorScreen><ToastProvider><App /></ToastProvider></ErrorScreen>
    </HashRouter>
  </StrictMode>,
)
