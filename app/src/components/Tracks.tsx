// Ścieżki wokalu w projekcie: wybór ścieżki do nagrywania, mikser ścieżek, fragment (pętla / dogrywka) i style efektów.
import { useState } from 'react'
import { Plus, Repeat, Square, Trash2, Volume2, VolumeX } from 'lucide-react'
import { MAIN_TRACK, ROLE_DEFAULTS, type Track, type TrackRole } from '../lib/api'
import { fmtTime, type MixSettings } from '../lib/audio'
import { STYLES, STYLE_NAMES, type DelayDiv, type VocalStyle } from '../lib/tracks'
import { BuySlot } from './Lyrics'
import { Sheet, Switch, ask } from './ui'

const ROLE_HINT: Record<TrackRole, string> = {
  double: 'Ta sama zwrotka drugi raz – grubszy wokal', adlib: 'Okrzyki i wstawki między wersami',
  harmony: 'Drugi głos w refrenie', other: 'Dowolna dodatkowa ścieżka',
}

export function TrackChips({ projectId, tracks, cur, setCur, limit, cost, onAdd, onBought, onLocked }: {
  projectId: string; tracks: Track[]; cur: string; setCur: (id: string) => void; limit: number; cost: number
  onAdd: (role: TrackRole) => Promise<void>; onBought: () => void; onLocked?: () => void // darmowy utwór: dodatkowe ścieżki są w planie
}) {
  const [open, setOpen] = useState(false)
  const used = tracks.length + 1
  const full = used >= limit
  return (
    <>
      <div className="row small" style={{ marginBottom: 8 }}><span className="grow muted">Nagrywasz na ścieżkę</span>{!onLocked && <span className="dim">{used}/{limit} ścieżek</span>}</div>
      <div className="note-tabs" style={{ marginBottom: 10 }}>
        <button className={'note-tab' + (cur === MAIN_TRACK ? ' on' : '')} onClick={() => setCur(MAIN_TRACK)}>Główny wokal</button>
        {tracks.map((t) => <button key={t.id} className={'note-tab' + (cur === t.id ? ' on' : '')} onClick={() => setCur(t.id)}>{t.name}</button>)}
        <button className="note-tab add" onClick={() => (onLocked ? onLocked() : setOpen(true))} aria-label="Nowa ścieżka"><Plus size={16} /></button>
      </div>
      <Sheet open={open} onClose={() => setOpen(false)}>
        <h2 style={{ margin: '0 0 6px', fontSize: 20 }}>Nowa ścieżka wokalu</h2>
        <p className="small muted" style={{ marginTop: 0 }}>W tym projekcie: {used}/{limit} ścieżek (z głównym wokalem).</p>
        {full ? (
          <div className="stack">
            <p className="small" style={{ margin: 0 }}>Limit ścieżek w tym projekcie. Dokup kolejną ścieżkę za 1 monetę – działa na stałe we wszystkich Twoich projektach.</p>
            <BuySlot projectId={projectId} kind="tracks" cost={cost} onDone={() => { onBought(); setOpen(false) }} />
          </div>
        ) : (
          <div className="stack">
            {(Object.keys(ROLE_DEFAULTS) as TrackRole[]).map((r) => (
              <button key={r} className="list-item" style={{ width: '100%', textAlign: 'left', padding: 12 }} onClick={async () => { await onAdd(r); setOpen(false) }}>
                <div className="grow"><div className="item-title small">{ROLE_DEFAULTS[r].name}</div><div className="item-sub">{ROLE_HINT[r]}</div></div><Plus size={18} />
              </button>
            ))}
          </div>
        )}
      </Sheet>
    </>
  )
}

export function TrackMixer({ tracks, onChange, onDelete, busy }: {
  tracks: Track[]; onChange: (id: string, patch: Partial<Track>) => void; onDelete: (t: Track) => void; busy: boolean
}) {
  if (!tracks.length) return null
  return (
    <div className="stack" style={{ marginTop: 14 }}>
      <div className="row"><b className="grow">Ścieżki</b>{busy && <span className="small muted">Przygotowuję ścieżki…</span>}</div>
      {tracks.map((t) => (
        <div key={t.id} className="list-item" style={{ padding: 10, flexWrap: 'wrap', rowGap: 4 }}>
          <button className="icon-btn" onClick={() => onChange(t.id, { muted: !t.muted })} aria-label={t.muted ? 'Włącz ścieżkę' : 'Wycisz ścieżkę'}>{t.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}</button>
          <div className="grow small" style={{ fontWeight: 700, minWidth: 80 }}>{t.name}</div>
          <button className="icon-btn" onClick={async () => { if (await ask({ title: `Usunąć ścieżkę „${t.name}”?`, text: 'Nagrania z tej ścieżki zostaną usunięte z telefonu.', ok: 'Usuń', danger: true })) onDelete(t) }} aria-label="Usuń ścieżkę"><Trash2 size={18} /></button>
          <div className="slider-row" style={{ width: '100%', margin: 0 }}><span className="small muted">Głośność</span>
            <input type="range" min={0} max={1.5} step={0.01} value={t.gain} onChange={(e) => onChange(t.id, { gain: +e.target.value })} /><span className="small">{Math.round(t.gain * 100)}</span></div>
          <div className="slider-row" style={{ width: '100%', margin: 0 }}><span className="small muted">Lewo/prawo</span>
            <input type="range" min={-1} max={1} step={0.05} value={t.pan} onChange={(e) => onChange(t.id, { pan: +e.target.value })} /><span className="small">{t.pan === 0 ? 'Ś' : t.pan < 0 ? `L${Math.round(-t.pan * 100)}` : `P${Math.round(t.pan * 100)}`}</span></div>
        </div>
      ))}
    </div>
  )
}

export interface Fragment { from: number; to: number; punch: boolean }
export function FragmentPanel({ dur, frag, setFrag, looping, onLoop, disabled }: {
  dur: number; frag: Fragment; setFrag: (f: Fragment) => void; looping: boolean; onLoop: () => void; disabled: boolean
}) {
  const set = (p: Partial<Fragment>) => {
    const f = { ...frag, ...p }
    if (f.to - f.from < 1) { if (p.from != null) f.to = Math.min(dur, f.from + 1); else f.from = Math.max(0, f.to - 1) }
    setFrag(f)
  }
  return (
    <div className="card" style={{ padding: 12, marginTop: 12 }}>
      <div className="row"><b className="grow">Fragment {fmtTime(frag.from)}–{fmtTime(frag.to)}</b>
        <button className="btn sm" disabled={disabled} onClick={onLoop}>{looping ? <><Square size={14} />Stop</> : <><Repeat size={16} />Pętla</>}</button></div>
      <div className="slider-row" style={{ margin: '6px 0 0' }}><span className="small muted">Od</span>
        <input type="range" min={0} max={Math.max(1, dur)} step={0.1} value={frag.from} onChange={(e) => set({ from: +e.target.value })} /><span className="small">{fmtTime(frag.from)}</span></div>
      <div className="slider-row" style={{ margin: 0 }}><span className="small muted">Do</span>
        <input type="range" min={0} max={Math.max(1, dur)} step={0.1} value={frag.to} onChange={(e) => set({ to: +e.target.value })} /><span className="small">{fmtTime(frag.to)}</span></div>
      <div className="row small" style={{ marginTop: 8 }}><span className="grow"><b>Dogrywka tylko tego fragmentu</b><br /><span className="muted">Nagranie startuje 2 s wcześniej i samo kończy się po fragmencie. W miksie zastępuje ten kawałek.</span></span>
        <Switch on={frag.punch} onChange={(v) => setFrag({ ...frag, punch: v })} /></div>
    </div>
  )
}

export function StylePanel({ mix, setMix, autoInfo, hasKey }: { mix: MixSettings; setMix: (m: MixSettings) => void; autoInfo: string | null; hasKey: boolean }) {
  const pick = (s: VocalStyle) => setMix(s === 'auto' ? { ...mix, style: 'auto' } : { ...mix, style: s, ...STYLES[s] })
  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ fontWeight: 700 }}>Styl efektów</div>
      <div className="small muted" style={{ marginBottom: 8 }}>{mix.style === 'auto' ? (autoInfo ?? 'Dobieram efekty do głosu i tempa bitu…') : 'Ręcznie wybrany styl – suwaki niżej możesz dalej zmieniać.'}</div>
      <div className="note-tabs">
        {(['auto', 'rap', 'trap', 'melodic', 'rnb'] as VocalStyle[]).map((s) => (
          <button key={s} className={'note-tab' + (mix.style === s ? ' on' : '')} onClick={() => pick(s)}>{s === 'auto' ? 'Auto' : STYLE_NAMES[s]}</button>
        ))}
      </div>
      <div className="slider-row" style={{ marginTop: 10, gridTemplateColumns: '76px 1fr auto' }}><span className="small muted">Delay</span>
        <input type="range" min={0} max={0.4} step={0.01} value={mix.delay} onChange={(e) => setMix({ ...mix, delay: +e.target.value })} />
        <select className="input" style={{ padding: '4px 6px', width: 'auto', minWidth: 64 }} value={mix.delayDiv} onChange={(e) => setMix({ ...mix, delayDiv: e.target.value as DelayDiv })}>
          <option value="1/8">1/8</option><option value="1/4">1/4</option><option value="1/4.">1/4 z kropką</option>
        </select></div>
      <div className="slider-row"><span className="small muted">Dubel</span>
        <input type="range" min={0} max={0.6} step={0.01} value={mix.double} onChange={(e) => setMix({ ...mix, double: +e.target.value })} /><span className="small">{Math.round(mix.double * 100)}</span></div>
      <div className="slider-row"><span className="small muted">Harmonie</span>
        <input type="range" min={0} max={0.6} step={0.01} value={mix.harmony} onChange={(e) => setMix({ ...mix, harmony: +e.target.value })} /><span className="small">{Math.round(mix.harmony * 100)}</span></div>
      {mix.harmony > 0 && <div className="small dim">Harmonie BRD TUNE: drugi głos tercję wyżej {hasKey ? 'w tonacji bitu' : '(tonacja bitu nieznana – kwinta wyżej)'}.</div>}
    </div>
  )
}
