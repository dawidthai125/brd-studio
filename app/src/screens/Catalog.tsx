import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Disc3 } from 'lucide-react'
import { listCatalog, startFreeSong, setProjectBeat, type Asset } from '../lib/api'
import { DemoBanner, TopBar, askText, newSong, useData, useToast, errText } from '../components/ui'
import { planPath, useFree } from '../components/free'
import { BeatRow } from './Beats'

// Katalog bitów BRD Studio – w cenie subskrypcji. Wybór bitu = nowy projekt z tym bitem.
export default function Catalog() {
  const nav = useNavigate()
  const toast = useToast()
  const free = useFree()
  const [beats] = useData(() => listCatalog())
  const [style, setStyle] = useState<string | null>(null)
  const styles = useMemo(() => [...new Set(beats?.map((b) => b.meta.style as string) ?? [])], [beats])
  const shown = beats?.filter((b) => !style || b.meta.style === style)

  const record = async (a: Asset) => {
    const name = String(a.meta.name || 'Nowy numer')
    try {
      if (free) {
        if (free.projectId) { nav(planPath()); return }
        const title = await askText({ title: 'Zacząć darmowy utwór na tym bicie?', text: 'Bez karty masz jeden utwór: nagranie i miks. Bitu nie da się potem zmienić, a usunięcie projektu nie zwraca darmowego utworu.', value: name, max: 120, label: 'Nazwa numeru', ok: 'Zaczynam' })
        if (!title) return
        nav(`/p/${(await startFreeSong(a, title)).id}`); return
      }
      const p = await newSong(name); if (!p) return
      await setProjectBeat(p.id, a); nav(`/p/${p.id}`)
    } catch (e) { toast(errText(e), true) }
  }

  return (
    <div className="screen">
      <TopBar title="Katalog bitów" />
      <DemoBanner />
      {free && <div className="card" style={{ marginTop: 0, marginBottom: 12 }}>
        <div style={{ fontWeight: 700 }}>{free.projectId ? 'Masz już darmowy utwór' : 'Pierwszy utwór bez karty'}</div>
        <div className="small muted">{free.projectId ? 'Kolejne numery, eksport i master są w planie BRD Studio.' : 'Posłuchaj fragmentów, wybierz bit, nagraj wokal i zmiksuj. Eksport i master są w planie BRD Studio (pierwsze 3 dni bez opłat).'}</div>
      </div>}
      <p className="muted small" style={{ marginTop: 0 }}>Bity BRD Studio w cenie subskrypcji. {free ? 'Z planem możesz' : 'Możesz'} wydać na nich swoje numery na Spotify, Apple Music, YouTube, TikToku i w innych serwisach, także zarabiając. Licencja nie jest na wyłączność i nie wygasa po końcu subskrypcji. Nie sprzedawaj samego bitu i nie zgłaszaj go do YouTube Content ID. Szczegóły: Regulamin, pkt 6.</p>
      {styles.length > 1 && (
        <div className="chips" style={{ marginBottom: 12 }}>
          <button className={'chip' + (!style ? ' on' : '')} onClick={() => setStyle(null)}>Wszystkie</button>
          {styles.map((s) => <button key={s} className={'chip' + (s === style ? ' on' : '')} onClick={() => setStyle(s)}>{s}</button>)}
        </div>
      )}
      {beats && !beats.length && <div className="empty"><div className="big"><Disc3 size={30} /></div>Katalog jest jeszcze pusty.</div>}
      {shown?.map((a) => <BeatRow key={a.id} a={a} pickLabel="Nagraj" onPick={() => record(a)} />)}
    </div>
  )
}
