import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Disc3, Mic, ChevronRight, Plus, FolderOpen, Loader2 } from 'lucide-react'
import { importProject } from '../lib/backup'
import { listProjects, createProject } from '../lib/api'
import { DemoBanner, TopBar, useData, useToast, errText } from '../components/ui'

function ago(iso: string) {
  const t = new Date(iso), m = Math.floor((Date.now() - t.getTime()) / 60000)
  if (Number.isNaN(m)) return ''
  if (m < 1) return 'przed chwilą' // także gdy zegar telefonu spóźnia się względem serwera
  if (m < 60) return `${m} min temu`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} godz. temu`
  const y = new Date(); y.setDate(y.getDate() - 1)
  if (t.toDateString() === y.toDateString()) return 'wczoraj'
  return t.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' })
}

export default function Projects() {
  const nav = useNavigate()
  const toast = useToast()
  const [projects, , loading] = useData(listProjects)
  const add = async () => { try { const p = await createProject('Nowy numer'); nav(`/p/${p.id}`) } catch (e) { toast(errText(e), true) } }
  const file = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState<string | null>(null)
  const onImport = async (f?: File) => {
    if (file.current) file.current.value = ''
    if (!f) return
    setImporting('Wczytuję')
    try {
      const r = await importProject(f, setImporting)
      const moved = r.moved.length ? ` Limit arkuszy: ${r.moved.join(', ')}.` : ''
      toast(r.skipped.length ? `Projekt wczytany. Pominięto: ${r.skipped.join(', ')}.${moved}` : `Projekt wczytany z kopii.${moved}`, r.skipped.length > 0)
      nav(`/p/${r.projectId}`)
    } catch (e) { toast(errText(e), true) } finally { setImporting(null) }
  }

  return (
    <div className="screen">
      <TopBar title="Projekty" />
      <DemoBanner />
      {!loading && !projects?.length && (
        <div className="empty">
          <div className="big"><Mic size={32} /></div>
          <div style={{ fontWeight: 800, fontSize: 20, color: 'var(--text)' }}>Pierwszy numer czeka</div>
          <p>Wybierz bit, nagraj wokal, zmiksuj i zrób master. Wszystko w jednym projekcie.</p>
          <button className="btn primary" onClick={add}><Plus size={20} />Nowy projekt</button>
        </div>
      )}
      <input ref={file} type="file" accept=".brdproj,application/zip,application/octet-stream" hidden onChange={(e) => void onImport(e.target.files?.[0])} />
      <button className="btn ghost sm" style={{ marginBottom: 8 }} disabled={!!importing} onClick={() => file.current?.click()}>
        {importing ? <><Loader2 size={16} className="spin" />{importing}…</> : <><FolderOpen size={16} />Wczytaj kopię projektu</>}</button>
      {projects?.map((p) => {
        const step = (p.beat_asset_id || p.catalog_beat_id) ? 'Bit wybrany' : 'Wybierz bit'
        return (
          <button key={p.id} className="list-item" style={{ width: '100%', textAlign: 'left' }} onClick={() => nav(`/p/${p.id}`)}>
            <div className={'thumb' + ((p.beat_asset_id || p.catalog_beat_id) ? ' grad' : '')}><Disc3 size={24} color={(p.beat_asset_id || p.catalog_beat_id) ? '#fff' : 'var(--dim)'} /></div>
            <div className="grow">
              <div className="item-title ellipsis">{p.title}</div>
              <div className="item-sub">{[p.bpm && `${Math.round(p.bpm)} BPM`, p.musical_key, ago(p.updated_at)].filter(Boolean).join(' · ')}</div>
              <div style={{ marginTop: 6 }}><span className={'tag' + ((p.beat_asset_id || p.catalog_beat_id) ? ' ok' : ' warn')}>{step}</span></div>
            </div>
            <ChevronRight size={20} color="var(--dim)" />
          </button>
        )
      })}
    </div>
  )
}
