import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import './styles.css'
import { changed, currentUser, getSubscription, onAuth, onChange, OfflineError, BEAT_GEN, type Subscription } from './lib/api'
import { initStore } from './lib/store'
import { TabBar, ToastProvider, LogoIcon } from './components/ui'
import { BackButton } from './components/BackButton'
import Login from './screens/Login'
import Paywall from './screens/Paywall'
import Projects from './screens/Projects'
import Beats from './screens/Beats'
import Generate from './screens/Generate'
import Catalog from './screens/Catalog'
import Studio from './screens/Studio'
import Account from './screens/Account'
import Legal from './screens/Legal'

type Gate = { state: 'loading' } | { state: 'out' } | { state: 'offline' } | { state: 'in'; sub: Subscription }

function App() {
  const [gate, setGate] = useState<Gate>({ state: 'loading' })
  const path = useLocation().pathname
  useEffect(() => {
    const check = async () => {
      try {
        const u = await currentUser()
        if (!u) return setGate({ state: 'out' })
        initStore(changed)
        setGate({ state: 'in', sub: await getSubscription() })
      } catch (e) {
        // Bez internetu nie pokazuj paywalla ani logowania – poczekaj na sieć.
        if (e instanceof OfflineError) setGate((g) => (g.state === 'in' ? g : { state: 'offline' }))
        else throw e
      }
    }
    void check()
    const a = onAuth(check), b = onChange(check)
    const online = () => void check()
    window.addEventListener('online', online)
    return () => { a(); b(); window.removeEventListener('online', online) }
  }, [])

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
  if (gate.state === 'out') return <div className="app"><Login /></div>
  if (!gate.sub.active) return <div className="app"><Paywall /></div>

  return (
    <div className="app">
      <Routes>
        <Route path="/" element={<><Projects /><TabBar /></>} />
        <Route path="/bity" element={<><Beats /><TabBar /></>} />
        <Route path="/katalog" element={<><Catalog /><TabBar /></>} />
        {BEAT_GEN && <Route path="/generuj" element={<><Generate /><TabBar /></>} />}
        <Route path="/konto" element={<><Account /><TabBar /></>} />
        <Route path="/p/:id" element={<Studio />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HashRouter>
      <BackButton />
      <ToastProvider><App /></ToastProvider>
    </HashRouter>
  </StrictMode>,
)
