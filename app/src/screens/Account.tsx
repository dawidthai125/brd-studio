import { useEffect, useState } from 'react'
import { App as CapApp } from '@capacitor/app'
import { Link, useNavigate } from 'react-router-dom'
import { planPath, useFree } from '../components/free'
import { Crown, LogOut, Shield, FileText, Trash2, ChevronRight, Plus, Minus, Gauge } from 'lucide-react'
import { perfTracks, type PerfResult } from '../lib/audio'
import { clipSupport } from '../lib/clip'
import { getSubscription, getTrialStatus, trialReset, getBalance, getLedger, getPacks, buyPack, signOut, currentUser, demoFirstPayment, restorePurchases, BEAT_GEN, type CoinPack } from '../lib/api'
import { DEMO } from '../lib/supabase'

// Wersja z builda (versionName w sklepie), a nie wpisana na sztywno.
function useAppVersion() {
  const [v, setV] = useState('')
  useEffect(() => { if (NATIVE) CapApp.getInfo().then((i) => setV(`${i.version} (${i.build})`)).catch(() => {}) }, [])
  return v || 'web'
}
import { manageSubscription, NATIVE, PurchaseCancelled } from '../lib/store'
import DeleteAccount from '../components/DeleteAccount'
import { DemoBanner, Sheet, TopBar, useData, useToast, errText, ask } from '../components/ui'

const REASONS: Record<string, string> = {
  subscription_grant: 'Monety z abonamentu', purchase: 'Zakup pakietu', beat_generation: 'Wygenerowany bit',
  job_refund: 'Zwrot za nieudany bit', project_slot: 'Dodatkowe miejsce w projekcie', store_refund: 'Zwrot w sklepie', admin: 'Korekta',
}
const zl = (v: number) => v.toFixed(2).replace('.', ',') + ' zł'

export default function Account() {
  const toast = useToast()
  const nav = useNavigate()
  const free = useFree()
  const [user] = useData(currentUser)
  const [sub] = useData(getSubscription)
  const appVer = useAppVersion()
  const [bal] = useData(getBalance)
  const [trial, reloadTrial] = useData(getTrialStatus)
  const [ledger] = useData(getLedger)
  const [packs] = useData(getPacks)
  const [busy, setBusy] = useState<string | null>(null)
  const [perf, setPerf] = useState<{ rows: PerfResult[]; err?: string; running: boolean; clip?: string } | null>(null)
  const runPerf = async () => {
    const rows: PerfResult[] = []
    const clip = await clipSupport().then((s) => `Klip MP4: ${s.method === 'webcodecs' ? 'szybka metoda (WebCodecs)' : s.method === 'recorder' ? 'w czasie rzeczywistym (MediaRecorder)' : 'nie działa'} – ${s.detail}`).catch((e) => `Klip MP4: błąd ${errText(e)}`)
    setPerf({ rows, running: true, clip })
    for (const n of [4, 8, 12, 16]) {
      try { rows.push(await perfTracks(n)); setPerf((p) => ({ ...p!, rows: [...rows], running: true })) }
      catch (e) { setPerf((p) => ({ ...p!, rows: [...rows], running: false, err: `${n} ścieżek: ${errText(e)}` })); return }
    }
    setPerf((p) => ({ ...p!, rows: [...rows], running: false }))
  }

  const buy = async (p: CoinPack) => {
    setBusy(p.product_id)
    try { await buyPack(p); toast(`+${p.coins} BRD Coins`) } catch (e) { if (!(e instanceof PurchaseCancelled)) toast(errText(e), true) } finally { setBusy(null) }
  }
  const doRestore = async () => {
    setBusy('restore')
    try { const n = await restorePurchases(); toast(n ? 'Zakupy przywrócone' : sub?.active ? 'Plan jest już aktywny – nie ma nic do przywrócenia' : 'Nie znaleziono zakupów', !n && !sub?.active) } catch (e) { toast(errText(e), true) } finally { setBusy(null) }
  }
  const daysLeft = sub?.until ? Math.max(0, Math.ceil((new Date(sub.until).getTime() - Date.now()) / 864e5)) : 0
  const best = packs && packs.length > 1 ? packs.reduce((a, b) => (b.price_pln / b.coins < a.price_pln / a.coins ? b : a)) : null

  return (
    <div className="screen">
      <TopBar title="Konto" right={<span />} />
      <DemoBanner />

      {free ? (
        <div className="card">
          <div style={{ fontWeight: 800, fontSize: 18 }}>Darmowy utwór: {free.projectId ? 'w projektach' : 'czeka na Ciebie'}</div>
          <p className="small muted" style={{ margin: '4px 0 12px' }}>Bez karty masz jeden utwór: bit z katalogu, nagranie i miks. Eksport, master, własne bity i kolejne numery są w planie BRD Studio. Pierwsze 3 dni bez opłat.</p>
          <button className="btn primary block" onClick={() => nav(planPath())}><Crown size={18} />Zobacz plan</button>
        </div>
      ) : <>
      <div className="card" style={{ background: 'var(--grad)', border: 0, color: '#fff' }}>
        <div className="small" style={{ fontWeight: 700, opacity: 0.85 }}>BRD Coins</div>
        <div style={{ fontSize: 48, fontWeight: 850, letterSpacing: '-0.03em', lineHeight: 1.1 }}>{bal ?? '–'}</div>
        <div className="small" style={{ opacity: 0.9 }}>1 moneta = +1 arkusz tekstu w wybranym projekcie albo +1 master na stałe dla konta{BEAT_GEN ? ' albo 1 wygenerowany bit' : ''} · +5 co miesiąc w abonamencie</div>
      </div>

      <div className="section-title">Dokup monety</div>
      {!sub?.active && <p className="small muted" style={{ margin: '0 4px 10px' }}>Pakiety są dostępne z aktywną subskrypcją.</p>}
      <div className="row" style={{ alignItems: 'stretch', paddingTop: 6 }}>
        {packs?.map((p) => (
          <button key={p.product_id} className="card grow" style={{ textAlign: 'left', position: 'relative', marginTop: 0 }} disabled={!sub?.active || busy !== null} onClick={() => buy(p)}>
            {best?.product_id === p.product_id && <span className="tag hot" style={{ position: 'absolute', top: -9, right: 10 }}>Najtaniej</span>}
            <div className="row" style={{ gap: 8 }}><span className="coin-dot">B</span><span style={{ fontSize: 26, fontWeight: 850 }}>{p.coins}</span></div>
            <div style={{ fontWeight: 700, marginTop: 8 }}>{zl(p.price_pln)}</div>
            <div className="small muted">{zl(p.price_pln / p.coins)} za monetę</div>
          </button>
        ))}
        {/* Miejsce na pakiety, zanim wczytają się ceny ze sklepu – bez przesuwania ekranu. */}
        {!packs && [0, 1].map((i) => (
          <div key={i} className="card grow" aria-hidden style={{ marginTop: 0, opacity: 0.4 }}>
            <div className="row" style={{ gap: 8 }}><span className="coin-dot">B</span><span style={{ fontSize: 26, fontWeight: 850 }}>…</span></div>
            <div style={{ fontWeight: 700, marginTop: 8 }}>&nbsp;</div>
            <div className="small muted">&nbsp;</div>
          </div>
        ))}
      </div>

      </>}

      <div className="section-title">Subskrypcja</div>
      <div className="list-item">
        <div className="thumb grad"><Crown size={24} color="#fff" /></div>
        <div className="grow">
          <div className="item-title">BRD Studio</div>
          <div className="item-sub">
            {sub?.status === 'trial' && `Okres próbny · zostało ${daysLeft} dni, potem ${sub.plan === 'yearly' ? '439,99 zł/rok' : '39,99 zł/mies.'}`}
            {sub?.status === 'active' && (sub.plan === 'yearly' ? 'Plan roczny · limity ×2 · ' : 'Plan miesięczny · ')}
            {sub?.status === 'active' && (sub.autoRenew === false ? `Aktywna · wygasa za ${daysLeft} dni, bez odnowienia` : `Aktywna · odnowienie za ${daysLeft} dni`)}
            {(sub?.status === 'none' || sub?.status === 'expired') && 'Nieaktywna'}
          </div>
        </div>
        <span className={'tag ' + (sub?.active ? 'ok' : 'warn')}>{sub?.active ? 'Aktywna' : 'Brak'}</span>
      </div>
      {trial?.trial && (
        <div className="card" style={{ marginTop: 10 }}>
          <div style={{ fontWeight: 700 }}>Okres próbny: miks i master w {trial.used}/{trial.limit} projektach</div>
          <div className="small muted">Usunięcie projektu nie zwraca miejsca. Pełny dostęp masz po pierwszej płatności.</div>
          {trial.used >= trial.limit && trial.resetsLeft > 0 && (
            <button className="btn sm block" style={{ marginTop: 10 }} disabled={busy !== null} onClick={async () => {
              if (!(await ask({ title: 'Odnowić limit okresu próbnego?', text: 'Dostaniesz miejsce na 2 kolejne projekty. Odnowić możesz tylko raz.', ok: 'Odnów limit' }))) return
              setBusy('trial'); try { await trialReset(); reloadTrial(); toast('Limit odnowiony: 2 kolejne projekty') } catch (e) { toast(errText(e), true) } finally { setBusy(null) }
            }}>Odnów limit (jednorazowo)</button>
          )}
        </div>
      )}
      {NATIVE && !DEMO && (
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          {sub?.active && <button className="btn sm grow" onClick={() => void manageSubscription()}>Zarządzaj subskrypcją</button>}
          <button className="btn ghost sm grow" disabled={busy !== null} onClick={doRestore}>{busy === 'restore' ? 'Sprawdzam…' : 'Przywróć zakupy'}</button>
        </div>
      )}
      {DEMO && sub?.status === 'trial' && (
        <button className="btn block sm" style={{ marginTop: 10 }} onClick={() => demoFirstPayment().then(() => toast('Demo: pierwsza płatność, +5 BRD Coins'))}>Demo: zasymuluj koniec okresu próbnego</button>
      )}

      {!!ledger?.length && <>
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
        <button className="row" style={{ padding: 16, width: '100%', borderBottom: '1px solid var(--line)' }} disabled={perf?.running} onClick={() => void runPerf()}><Gauge size={20} color="var(--muted)" /><span className="grow" style={{ textAlign: 'left' }}>{perf?.running ? 'Test wydajności trwa…' : 'Test wydajności telefonu'}</span></button>
        {perf && <div className="small" style={{ padding: '8px 16px', borderBottom: '1px solid var(--line)' }} data-testid="perf">
          {perf.clip && <div style={{ marginBottom: 4 }}>{perf.clip}</div>}
          {perf.rows.map((r) => <div key={r.tracks}>{r.tracks} ścieżek × 3 min: przygotowanie {String(r.bakeS).replace('.', ',')} s, miks {String(r.mixS).replace('.', ',')} s ({String(r.speed).replace('.', ',')}× szybciej niż odtwarzanie), ok. {r.mb} MB</div>)}
          {perf.err && <div style={{ color: '#FF5A5A' }}>Błąd: {perf.err}</div>}
          {!perf.running && !perf.err && <div className="muted">Test zakończony.</div>}
        </div>}
        <button className="row" style={{ padding: 16, width: '100%' }} onClick={() => void signOut()}><LogOut size={20} color="var(--muted)" /><span className="grow" style={{ textAlign: 'left' }}>Wyloguj</span></button>
      </div>
      <DeleteAccount subActive={!!sub?.active} />
      <p className="center small dim">{user?.email ?? ''} · wersja {appVer}</p>

    </div>
  )
}
