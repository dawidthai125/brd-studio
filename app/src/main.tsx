import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import './styles.css'
import { changed, currentUser, getSubscription, onAuth, onChange, BEAT_GEN, type Subscription } from './lib/api'
import { initStore } from './lib/store'
import { TabBar, ToastProvider, LogoIcon } from './components/ui'
import Login from './screens/Login'
import Paywall from './screens/Paywall'
import Projects from './screens/Projects'
import Beats from './screens/Beats'
import Generate from './screens/Generate'
import Catalog from './screens/Catalog'
import Studio from './screens/Studio'
import Account from './screens/Account'
import Legal from './screens/Legal'

type Gate = { state: 'loading' } | { state: 'out' } | { state: 'in'; sub: Subscription }

function App() {
  const [gate, setGate] = useState<Gate>({ state: 'loading' })
  const path = useLocation().pathname
  useEffect(() => {
    const check = async () => {
      const u = await currentUser()
      if (!u) return setGate({ state: 'out' })
      initStore(changed)
      setGate({ state: 'in', sub: await getSubscription() })
    }
    void check()
    const a = onAuth(check), b = onChange(check)
    return () => { a(); b() }
  }, [])

  // Regulamin i prywatność są dostępne zawsze, także przed zalogowaniem i na paywallu.
  if (path === '/regulamin' || path === '/prywatnosc') return <div className="app"><Legal /></div>
  if (gate.state === 'loading') return <div style={{ height: '100%', display: 'grid', placeItems: 'center' }}><LogoIcon size={72} /></div>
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
      <ToastProvider><App /></ToastProvider>
    </HashRouter>
  </StrictMode>,
)
