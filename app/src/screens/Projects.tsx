import { useNavigate } from 'react-router-dom'
import { Disc3, Mic, ChevronRight, Plus } from 'lucide-react'
import { listProjects, createProject } from '../lib/api'
import { DemoBanner, TopBar, useData, useToast, errText } from '../components/ui'

function ago(iso: string) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'przed chwilą'
  if (m < 60) return `${m} min temu`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} godz. temu`
  return new Date(iso).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' })
}

export default function Projects() {
  const nav = useNavigate()
  const toast = useToast()
  const [projects, , loading] = useData(listProjects)
  const add = async () => { try { const p = await createProject('Nowy numer'); nav(`/p/${p.id}`) } catch (e) { toast(errText(e), true) } }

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
