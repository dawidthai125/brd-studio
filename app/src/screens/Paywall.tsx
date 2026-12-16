import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronLeft, Mic, SlidersHorizontal, Sparkles, Wand2, Check, Disc3, FileText } from 'lucide-react'
import { startTrial, signOut, restorePurchases, getPlanOffer, BEAT_GEN, type Plan } from '../lib/api'
import { PurchaseCancelled } from '../lib/store'
import DeleteAccount from '../components/DeleteAccount'
import { errText, useData, useToast, Wordmark } from '../components/ui'

const features = [
  { ic: Mic, t: 'Wokal na kilku ścieżkach', d: 'Główny wokal, dubel, adliby i chórki. Dogrywka fragmentu, pętla i wybór najlepszych podejść.' },
  { ic: SlidersHorizontal, t: 'Miks i BRD TUNE', d: 'Efekty dobrane automatycznie do głosu i bitu: pogłos, delay do tempa, dubel, harmonie i strojenie.' },
  { ic: Wand2, t: 'Master gotowy do wydania', d: 'Głośność i brzmienie jak w streamingu.' },
  { ic: Disc3, t: 'Katalog bitów BRD Studio', d: 'Gotowe bity w cenie subskrypcji – wybierz i nagrywaj.' },
  { ic: FileText, t: 'Tekst na ekranie przy nagrywaniu', d: 'Notatnik w projekcie, odliczanie i płynne przewijanie tekstu.' },
  { ic: Sparkles, t: '5 BRD Coins co miesiąc', d: BEAT_GEN ? '1 moneta = 1 bit z opisu albo dodatkowe miejsce w projekcie.' : '1 moneta = dodatkowy arkusz tekstu w projekcie albo dodatkowy master dla konta.' },
]

// backTo: paywall otwarty z darmowego utworu – można wrócić bez kupowania.
export default function Paywall({ backTo }: { backTo?: string }) {
  const nav = useNavigate()
  const toast = useToast()
  const [busy, setBusy] = useState<'buy' | 'restore' | null>(null)
  const [offer] = useData(getPlanOffer)
  const [plan, setPlan] = useState<Plan>('monthly')
  const yearly = !!offer?.yearlyEnabled && plan === 'yearly'
  const zl = (v: number) => v.toFixed(2).replace('.', ',') + ' zł'
  const go = async () => {
    setBusy('buy')
    try { await startTrial(offer?.yearlyEnabled ? plan : 'monthly') } catch (e) { if (!(e instanceof PurchaseCancelled)) toast(errText(e), true) } finally { setBusy(null) }
  }
  const doRestore = async () => {
    setBusy('restore')
    try { const n = await restorePurchases(); toast(n ? 'Zakupy przywrócone' : 'Nie znaleziono zakupów na tym koncie sklepu', !n) }
    catch (e) { toast(errText(e), true) } finally { setBusy(null) }
  }
  return (
    <div className="hero" style={{ paddingTop: 'calc(var(--top) + 24px)' }}>
      {backTo && <button className="btn ghost sm" style={{ alignSelf: 'flex-start', marginBottom: 12, paddingLeft: 4 }} onClick={() => nav(backTo, { replace: true })}><ChevronLeft size={20} />Wróć</button>}
      <Wordmark size={20} />
      <h1 style={{ fontSize: 32, marginTop: 28 }}>Wszystko, czego<br />potrzebujesz do <span className="grad-text">numeru</span></h1>
      {backTo && <p className="muted" style={{ margin: '0 0 4px' }}>Darmowy utwór zostaje w aplikacji. Z planem wyeksportujesz go, zrobisz master i zaczniesz kolejne numery.</p>}
      <div style={{ margin: '8px 0 20px' }}>
        {features.map(({ ic: Ic, t, d }) => (
          <div className="feature" key={t}>
            <div className="ic"><Ic size={20} /></div>
            <div><div style={{ fontWeight: 700 }}>{t}</div><div className="muted small">{d}</div></div>
          </div>
        ))}
      </div>
      <div style={{ flex: 1 }} />
      {offer?.yearlyEnabled && (
        <div className="seg" style={{ marginBottom: 10 }}>
          <button className={plan === 'monthly' ? 'on' : ''} onClick={() => setPlan('monthly')}>Miesięcznie</button>
          <button className={plan === 'yearly' ? 'on' : ''} onClick={() => setPlan('yearly')}>Rocznie · miesiąc gratis</button>
        </div>
      )}
      <div className="price-card">
        <div className="row"><span className="tag hot">3 dni za darmo</span><span className="grow" /><Check size={18} color="var(--ok)" /></div>
        <div className="row" style={{ marginTop: 10, alignItems: 'baseline', gap: 6 }}>
          <span className="price">{yearly ? zl(offer!.yearlyPrice) : zl(offer?.monthlyPrice ?? 39.99)}</span><span className="muted">/ {yearly ? 'rok' : 'miesiąc'} po okresie próbnym</span>
        </div>
        {yearly && <div className="small" style={{ marginTop: 4 }}>12 miesięcy w cenie 11 · <b>10 BRD Coins co miesiąc</b> · wszystkie limity ×2 (ścieżki, arkusze, mastery, chmura)</div>}
        <div className="muted small" style={{ marginTop: 4 }}>Okres próbny: miks i master w 2 projektach. Anulujesz w dowolnym momencie w ustawieniach sklepu. Bez opłat w okresie próbnym.</div>
      </div>
      <div className="spacer" />
      <button className="btn primary block" disabled={busy !== null} onClick={go}>{busy === 'buy' ? 'Łączę ze sklepem…' : 'Zacznij 3 dni za darmo'}</button>
      <div className="row" style={{ justifyContent: 'center', marginTop: 6 }}>
        <button className="btn ghost sm" disabled={busy !== null} onClick={doRestore}>{busy === 'restore' ? 'Sprawdzam…' : 'Przywróć zakupy'}</button>
        <button className="btn ghost sm" onClick={() => void signOut()}>Wyloguj</button>
        <DeleteAccount subActive={false} compact />
      </div>
      <p className="center small dim" style={{ margin: '4px 0 0' }}>
        Subskrypcja odnawia się automatycznie co {yearly ? 'rok' : 'miesiąc'}, dopóki jej nie anulujesz w ustawieniach sklepu. · <Link to="/regulamin">Regulamin</Link> · <Link to="/prywatnosc">Prywatność</Link>
      </p>
    </div>
  )
}
