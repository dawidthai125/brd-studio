import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Sparkles, Loader2 } from 'lucide-react'
import { generateBeat, getBalance, updateProject, type JobPhase } from '../lib/api'
import { DEMO } from '../lib/supabase'
import { DemoBanner, TopBar, useData, useToast, errText } from '../components/ui'

const STYLES = ['Boom bap', 'Trap', 'Drill', 'Melodyjny', 'Lo-fi', 'Orkiestrowy', 'Hyperpop', 'Old school']
const LENGTHS = [{ s: 90, l: '1:30' }, { s: 150, l: '2:30' }, { s: 180, l: '3:00' }]

export default function Generate() {
  const nav = useNavigate()
  const toast = useToast()
  const [params] = useSearchParams()
  const projectId = params.get('p')
  const [bal] = useData(getBalance)
  const [prompt, setPrompt] = useState('')
  const [style, setStyle] = useState('Boom bap')
  const [bpm, setBpm] = useState(90)
  const [minor, setMinor] = useState(true)
  const [seconds, setSeconds] = useState(150)
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState<JobPhase>('queued')

  const go = async () => {
    setBusy(true)
    try {
      setPhase('queued')
      const a = await generateBeat({ prompt, style, bpm, minor, seconds, project_id: projectId }, setPhase)
      toast('Bit gotowy')
      // na żywo serwer sam przypina bit do projektu; w demo robimy to tutaj
      if (projectId) { if (DEMO) await updateProject(projectId, { beat_asset_id: a.id, bpm, musical_key: minor ? 'moll' : 'dur' }); nav(-1) }
      else nav('/bity')
    } catch (e) { toast(errText(e), true) } finally { setBusy(false) }
  }

  return (
    <div className="screen">
      <TopBar title="Generuj bit" back={!!projectId} />
      <DemoBanner />
      <label className="field" style={{ marginTop: 0 }}>
        <span>Opisz klimat</span>
        <textarea className="input" maxLength={300} placeholder="np. mroczny, uliczny bit z pianinem i ciężką stopą, nocne miasto" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </label>

      <div className="section-title">Styl</div>
      <div className="chips">{STYLES.map((s) => <button key={s} className={'chip' + (s === style ? ' on' : '')} onClick={() => setStyle(s)}>{s}</button>)}</div>

      <div className="section-title">Tempo i nastrój</div>
      <div className="card">
        <div className="row"><span className="grow" style={{ fontWeight: 700 }}>Tempo</span><span style={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{bpm} BPM</span></div>
        <input type="range" min={60} max={170} value={bpm} onChange={(e) => setBpm(+e.target.value)} aria-label="Tempo" />
        <div className="spacer" />
        <div className="seg">
          <button className={minor ? 'on' : ''} onClick={() => setMinor(true)}>Mroczny (moll)</button>
          <button className={!minor ? 'on' : ''} onClick={() => setMinor(false)}>Jasny (dur)</button>
        </div>
      </div>

      <div className="section-title">Długość</div>
      <div className="seg">{LENGTHS.map((x) => <button key={x.s} className={seconds === x.s ? 'on' : ''} onClick={() => setSeconds(x.s)}>{x.l}</button>)}</div>

      <div className="spacer" /><div className="spacer" />
      <button className="btn primary block" disabled={busy || (bal ?? 0) < 1} onClick={go}>
        {busy ? <><Loader2 size={20} className="spin" />{phase === 'running' ? 'Generuję i sprawdzam jakość…' : 'Czekam na serwer…'}</> : <><Sparkles size={20} />Generuj · 1 BRD Coin</>}
      </button>
      <p className="center small muted" style={{ marginTop: 10 }}>
        {(bal ?? 0) < 1 ? <>Brak monet. <button className="grad-text" style={{ fontWeight: 700 }} onClick={() => nav('/konto')}>Dokup BRD Coins</button></> : <>Masz {bal} BRD Coins. Gotowy bit trafi do zakładki Bity.</>}
      </p>
    </div>
  )
}
