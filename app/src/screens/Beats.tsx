import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Upload, Play, Pause, Trash2, Sparkles, Music2 } from 'lucide-react'
import { listAssets, uploadAsset, deleteAsset, assetUrl, BEAT_GEN, type Asset } from '../lib/api'
import { loadBuffer, fmtTime } from '../lib/audio'
import { DemoBanner, TopBar, useData, useToast, errText } from '../components/ui'

export function beatName(a: Asset) { return (a.meta.name as string) || (a.source === 'upload' ? 'Wgrany bit' : 'Bit') }
export function beatInfo(a: Asset) {
  return [a.source === 'catalog' ? a.meta.style as string : null, a.meta.bpm && `${a.meta.bpm} BPM`, a.meta.key as string, a.duration_s && fmtTime(Number(a.duration_s)), a.meta.generated ? 'z opisu' : a.source === 'upload' ? 'wgrany' : null]
    .filter(Boolean).join(' · ')
}

// Wgranie pliku: odczyt długości lokalnie, zapis do Storage i tabeli assets.
export async function pickAndUploadBeat(file: File, projectId: string | null) {
  if (!file.type.startsWith('audio/') && !/\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(file.name)) throw new Error('To nie jest plik audio')
  if (file.size > 100 * 1024 * 1024) throw new Error('Plik jest większy niż 100 MB')
  const buf = await loadBuffer(file)
  return uploadAsset(file, 'beat', projectId, { name: file.name.replace(/\.[^.]+$/, ''), duration: Math.round(buf.duration) })
}

// Podgląd bitu: tylko jeden naraz, zatrzymywany po wyjściu z ekranu (np. po „Nagraj” w katalogu).
let nowPlaying: { audio: HTMLAudioElement; stop: () => void } | null = null

export function BeatRow({ a, onPick, onDelete, pickLabel }: { a: Asset; onPick?: () => void; onDelete?: () => void; pickLabel?: string }) {
  const [audio] = useState(() => new Audio())
  const [playing, setPlaying] = useState(false)
  useEffect(() => () => { audio.pause(); if (nowPlaying?.audio === audio) nowPlaying = null }, [audio])
  const toggle = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (playing) { audio.pause(); setPlaying(false); if (nowPlaying?.audio === audio) nowPlaying = null; return }
    nowPlaying?.stop()
    if (!audio.src) { const u = await assetUrl(a); if (!u) return; audio.src = u }
    audio.onended = () => setPlaying(false)
    try { await audio.play() } catch { setPlaying(false); return }
    setPlaying(true)
    nowPlaying = { audio, stop: () => { audio.pause(); setPlaying(false) } }
  }
  return (
    <div className="list-item" onClick={pickLabel ? undefined : onPick} style={{ cursor: onPick && !pickLabel ? 'pointer' : undefined }}>
      <button className="icon-btn play" onClick={toggle} aria-label={playing ? 'Pauza' : 'Odtwórz'}>{playing ? <Pause size={20} /> : <Play size={20} style={{ marginLeft: 2 }} />}</button>
      <div className="grow">
        <div className="item-title ellipsis">{beatName(a)}</div>
        <div className="item-sub">{beatInfo(a)}</div>
      </div>
      {a.meta.generated ? <span className="tag hot">AI</span> : null}
      {pickLabel && <button className="btn sm primary" onClick={(e) => { e.stopPropagation(); onPick?.() }}>{pickLabel}</button>}
      {onDelete && <button className="icon-btn" onClick={(e) => { e.stopPropagation(); onDelete() }} aria-label="Usuń"><Trash2 size={18} /></button>}
    </div>
  )
}

export default function Beats() {
  const nav = useNavigate()
  const toast = useToast()
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [beats] = useData(() => listAssets({ kind: 'beat' }))

  const onFile = async (f?: File) => {
    if (!f) return
    setBusy(true)
    try { await pickAndUploadBeat(f, null); toast('Bit wgrany') } catch (e) { toast(errText(e), true) } finally { setBusy(false); if (file.current) file.current.value = '' }
  }

  return (
    <div className="screen">
      <TopBar title="Moje bity" />
      <DemoBanner />
      <div className="row">
        <button className="btn grow" disabled={busy} onClick={() => file.current?.click()}><Upload size={18} />{busy ? 'Wgrywanie…' : 'Wgraj bit'}</button>
        {BEAT_GEN && <button className="btn primary grow" onClick={() => nav('/generuj')}><Sparkles size={18} />Generuj</button>}
      </div>
      <input ref={file} type="file" accept="audio/*" hidden onChange={(e) => onFile(e.target.files?.[0])} />

      <div className="section-title">Moje bity</div>
      {!beats?.length && (
        <div className="empty"><div className="big"><Music2 size={30} /></div>Nie masz jeszcze własnych bitów. Wgraj plik MP3/WAV albo wybierz bit z zakładki Katalog.</div>
      )}
      {beats?.map((a) => <BeatRow key={a.id} a={a} onDelete={async () => { if (confirm('Usunąć ten bit?')) await deleteAsset(a) }} />)}
    </div>
  )
}
