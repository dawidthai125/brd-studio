import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Crown, LogOut, Shield, FileText, Trash2, ChevronRight, Plus, Minus } from 'lucide-react'
import { getSubscription, getBalance, getLedger, getPacks, buyPack, signOut, currentUser, demoFirstPayment, deleteAccount, restorePurchases, BEAT_GEN, type CoinPack } from '../lib/api'
import { DEMO } from '../lib/supabase'
import { manageSubscription, NATIVE, PurchaseCancelled } from '../lib/store'
import { DemoBanner, Sheet, TopBar, useData, useToast, errText } from '../components/ui'

const REASONS: Record<string, string> = {
  subscription_grant: 'Monety z abonamentu', purchase: 'Zakup pakietu', beat_generation: 'Wygenerowany bit',
  job_refund: 'Zwrot za nieudany bit', store_refund: 'Zwrot w sklepie', admin: 'Korekta',
}
const zl = (v: number) => v.toFixed(2).replace('.', ',') + ' zł'

export default function Account() {
  const toast = useToast()
  const [user] = useData(currentUser)
  const [sub] = useData(getSubscription)
  const [bal] = useData(getBalance)
  const [ledger] = useData(getLedger)
  const [packs] = useData(getPacks)
  const [busy, setBusy] = useState<string | null>(null)
  const [delOpen, setDelOpen] = useState(false)
  const [delText, setDelText] = useState('')
  const doDelete = async () => {
    setBusy('delete')
    try { await deleteAccount() } catch (e) { toast(errText(e), true) } finally { setBusy(null) }
  }

  const buy = async (p: CoinPack) => {
    setBusy(p.product_id)
    try { await buyPack(p); toast(`+${p.coins} BRD Coins`) } catch (e) { if (!(e instanceof PurchaseCancelled)) toast(errText(e), true) } finally { setBusy(null) }
  }
  const doRestore = async () => {
    setBusy('restore')
    try { const n = await restorePurchases(); toast(n ? 'Zakupy przywrócone' : 'Nie znaleziono zakupów', !n) } catch (e) { toast(errText(e), true) } finally { setBusy(null) }
  }
  const daysLeft = sub?.until ? Math.max(0, Math.ceil((new Date(sub.until).getTime() - Date.now()) / 864e5)) : 0
  const best = packs && packs.length > 1 ? packs.reduce((a, b) => (b.price_pln / b.coins < a.price_pln / a.coins ? b : a)) : null

  return (
    <div className="screen">
      <TopBar title="Konto" right={<span />} />
      <DemoBanner />

      {BEAT_GEN && <>
      <div className="card" style={{ background: 'var(--grad)', border: 0, color: '#fff' }}>
        <div className="small" style={{ fontWeight: 700, opacity: 0.85 }}>BRD Coins</div>
        <div style={{ fontSize: 48, fontWeight: 850, letterSpacing: '-0.03em', lineHeight: 1.1 }}>{bal ?? '–'}</div>
        <div className="small" style={{ opacity: 0.9 }}>1 moneta = 1 wygenerowany bit · +10 co miesiąc w abonamencie</div>
      </div>

      <div className="section-title">Dokup monety</div>
      {!sub?.active && <p className="small muted" style={{ margin: '0 4px 10px' }}>Pakiety są dostępne z aktywną subskrypcją.</p>}
      <div className="row" style={{ alignItems: 'stretch', paddingTop: 6 }}>
        {packs?.map((p) => (
          <button key={p.product_id} className="card grow" style={{ textAlign: 'left', position: 'relative', marginTop: 0 }} disabled={!sub?.active || busy !== null} onClick={() => buy(p)}>
            {best?.product_id === p.product_id && <span className="tag hot" style={{ position: 'absolute', top: -9, right: 10 }}>Najtaniej</span>}
            <div className="row" style={{ gap: 8 }}><span className="coin-dot">B</span><span style={{ fontSize: 26, fontWeight: 850 }}>{p.coins}</span></div>
            <div style={{ fontWeight: 700, marginTop: 8 }}>{zl(p.price_pln)}</div>
            <div className="small muted">{zl(p.price_pln / p.coins)} za bit</div>
          </button>
        ))}
      </div>

      </>}

      <div className="section-title">Subskrypcja</div>
      <div className="list-item">
        <div className="thumb grad"><Crown size={24} color="#fff" /></div>
        <div className="grow">
          <div className="item-title">BRD Studio</div>
          <div className="item-sub">
            {sub?.status === 'trial' && `Okres próbny · zostało ${daysLeft} dni, potem 39,99 zł/mies.`}
            {sub?.status === 'active' && (sub.autoRenew === false ? `Aktywna · wygasa za ${daysLeft} dni, bez odnowienia` : `Aktywna · odnowienie za ${daysLeft} dni`)}
            {(sub?.status === 'none' || sub?.status === 'expired') && 'Nieaktywna'}
          </div>
        </div>
        <span className={'tag ' + (sub?.active ? 'ok' : 'warn')}>{sub?.active ? 'Aktywna' : 'Brak'}</span>
      </div>
      {NATIVE && !DEMO && (
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          {sub?.active && <button className="btn sm grow" onClick={() => void manageSubscription()}>Zarządzaj subskrypcją</button>}
          <button className="btn ghost sm grow" disabled={busy !== null} onClick={doRestore}>{busy === 'restore' ? 'Sprawdzam…' : 'Przywróć zakupy'}</button>
        </div>
      )}
      {DEMO && sub?.status === 'trial' && (
        <button className="btn block sm" style={{ marginTop: 10 }} onClick={() => demoFirstPayment().then(() => toast(BEAT_GEN ? 'Demo: pierwsza płatność, +10 BRD Coins' : 'Demo: pierwsza płatność'))}>Demo: zasymuluj koniec okresu próbnego</button>
      )}

      {BEAT_GEN && !!ledger?.length && <>
        <div className="section-title">Historia monet</div>
        <div className="card" style={{ padding: '4px 16px' }}>
          {ledger.map((l) => (
            <div key={l.id} className="row" style={{ padding: '12px 0', borderBottom: '1px solid var(--line)' }}>
              <span className="icon-btn" style={{ width: 34, height: 34, borderRadius: 10, color: l.delta > 0 ? 'var(--ok)' : 'var(--muted)' }}>{l.delta > 0 ? <Plus size={16} /> : <Minus size={16} />}</span>
              <div className="grow"><div className="small" style={{ fontWeight: 600 }}>{REASONS[l.reason] ?? l.reason}</div>
                <div className="small dim">{new Date(l.created_at).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div></div>
              <span style={{ fontWeight: 800, color: l.delta > 0 ? 'var(--ok)' : 'var(--text)' }}>{l.delta > 0 ? '+' : ''}{l.delta}</span>
            </div>
          ))}
        </div>
      </>}

      <div className="section-title">Ustawienia</div>
      <div className="card" style={{ padding: 0 }}>
        {[
          { ic: FileText, t: 'Regulamin', to: '/regulamin' },
          { ic: Shield, t: 'Prywatność i dane', to: '/prywatnosc' },
        ].map(({ ic: Ic, t, to }) => (
          <Link key={t} to={to} className="row" style={{ padding: 16, borderBottom: '1px solid var(--line)', color: 'inherit', textDecoration: 'none' }}><Ic size={20} color="var(--muted)" /><span className="grow">{t}</span><ChevronRight size={18} color="var(--dim)" /></Link>
        ))}
        <button className="row" style={{ padding: 16, width: '100%' }} onClick={() => void signOut()}><LogOut size={20} color="var(--muted)" /><span className="grow" style={{ textAlign: 'left' }}>Wyloguj</span></button>
      </div>
      <button className="btn ghost danger block" style={{ marginTop: 10 }} onClick={() => { setDelText(''); setDelOpen(true) }}><Trash2 size={18} />Usuń konto</button>
      <p className="center small dim">{user?.email ?? ''} · wersja 0.1</p>

      <Sheet open={delOpen} onClose={() => setDelOpen(false)}>
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Usunąć konto na zawsze?</h2>
        <p className="muted small" style={{ marginTop: 0 }}>Usuniemy wszystkie projekty, nagrania, bity, mastery{BEAT_GEN ? ' i BRD Coins' : ''}. Tego nie da się cofnąć.</p>
        {sub?.active && <p className="small" style={{ color: 'var(--warn)' }}>Subskrypcję anuluj osobno w ustawieniach App Store lub Google Play – usunięcie konta jej nie zatrzymuje.</p>}
        <label className="field"><span>Wpisz USUŃ, żeby potwierdzić</span><input className="input" value={delText} onChange={(e) => setDelText(e.target.value)} autoCapitalize="characters" /></label>
        <div className="spacer" />
        <button className="btn block" style={{ background: '#FF3344', border: 0, color: '#fff' }} disabled={delText.trim().toUpperCase() !== 'USUŃ' || busy !== null} onClick={doDelete}>{busy === 'delete' ? 'Usuwam…' : 'Usuń konto'}</button>
        <button className="btn ghost block" onClick={() => setDelOpen(false)}>Anuluj</button>
      </Sheet>
    </div>
  )
}
