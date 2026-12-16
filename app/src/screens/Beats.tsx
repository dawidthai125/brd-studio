import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Upload, Play, Pause, Trash2, Sparkles, Music2 } from 'lucide-react'
import { listAssets, uploadAsset, deleteAsset, assetUrl, beatPreviewUrl, BEAT_GEN, type Asset } from '../lib/api'
import { loadBuffer, fmtTime, claimHtmlAudio, releaseHtmlAudio } from '../lib/audio'
import { planPath, useFree } from '../components/free'
import { DemoBanner, TopBar, useData, useToast, errText, ask } from '../components/ui'

export function beatName(a: Asset) { return (a.meta.name as string) || (a.source === 'upload' ? 'Wgrany bit' : 'Bit') }
export function beatInfo(a: Asset) {
  return [a.source === 'catalog' ? a.meta.style as string : null, a.meta.bpm && `${a.meta.bpm} BPM`, a.meta.key as string, a.duration_s && fmtTime(Number(a.duration_s)), a.meta.generated ? 'z opisu' : a.source === 'upload' ? 'wgrany' : null]
    .filter(Boolean).join(' · ')
}

// Pliki do wyboru: typy i rozszerzenia (samo „audio/*” na iPhonie otwiera bibliotekę Muzyki zamiast Plików).
export const BEAT_ACCEPT = 'audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/aac,audio/flac,audio/ogg'
const MAX_BEAT_MB = 60 // tyle przyjmuje serwer
const EXT_MIME: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg' }

// Prawdziwy typ pliku: telefony podają różne nazwy („audio/mp3”, „audio/x-m4a”, pusty typ) albo plik bez rozszerzenia.
async function audioMime(file: File): Promise<string | null> {
  const h = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const str = (a: number, b: number) => String.fromCharCode(...h.slice(a, b))
  if (str(0, 4) === 'RIFF' && str(8, 12) === 'WAVE') return 'audio/wav'
  if (str(0, 3) === 'ID3' || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0 && (h[1] & 0x06) !== 0)) return 'audio/mpeg'
  if (str(0, 4) === 'fLaC') return 'audio/flac'
  if (str(0, 4) === 'OggS') return 'audio/ogg'
  if (str(4, 8) === 'ftyp') return 'audio/mp4'
  if (h[0] === 0xff && (h[1] & 0xf6) === 0xf0) return 'audio/aac'
  return EXT_MIME[/\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? ''] ?? null
}

// Wgranie pliku: rozpoznanie formatu, odczyt długości lokalnie, zapis do Storage i tabeli assets.
export async function pickAndUploadBeat(file: File, projectId: string | null) {
  if (file.size > MAX_BEAT_MB * 1024 * 1024) throw new Error(`Plik jest za duży (${Math.round(file.size / 1048576)} MB). Maksymalnie ${MAX_BEAT_MB} MB – zapisz bit jako MP3.`)
  const mime = await audioMime(file)
  if (!mime) throw new Error('Nie rozpoznaję tego pliku. Wgraj bit w formacie MP3 albo WAV.')
  const blob = new Blob([file], { type: mime })
  let duration: number
  try { duration = (await loadBuffer(blob)).duration }
  catch { throw new Error('Nie udało się odczytać dźwięku z tego pliku. Zapisz bit jako MP3 albo WAV 16/24-bit i spróbuj ponownie.') }
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'Wgrany bit'
  // ten sam plik drugi raz: użyj bitu, który już jest w „Moje bity”, zamiast robić kopię
  const same = (await listAssets({ kind: 'beat' })).find((a) => a.source === 'upload' && a.meta.name === name &&
    // starsze bity (sprzed zapisu rozmiaru) porównujemy po nazwie i długości
    (a.meta.size != null ? Number(a.meta.size) === file.size : Math.round(Number(a.meta.duration)) === Math.round(duration)))
  if (same) return { ...same, meta: { ...same.meta, existing: true } }
  // Bit trafia do biblioteki konta (bez projektu) – usunięcie projektu go nie kasuje.
  void projectId
  return uploadAsset(blob, 'beat', null, { name, duration: Math.round(duration), size: file.size })
}

// Podgląd bitu: tylko jeden naraz (wspólnie z masterami, claimHtmlAudio), zatrzymywany po wyjściu z ekranu.

export function BeatRow({ a, onPick, onDelete, pickLabel }: { a: Asset; onPick?: () => void; onDelete?: () => void; pickLabel?: string }) {
  const [audio] = useState(() => new Audio())
  const toast = useToast()
  const [playing, setPlaying] = useState(false)
  const free = useFree()
  useEffect(() => () => { audio.pause(); releaseHtmlAudio(audio) }, [audio])
  const toggle = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (playing) { audio.pause(); setPlaying(false); releaseHtmlAudio(audio); return }
    claimHtmlAudio(audio, () => { audio.pause(); setPlaying(false) })
    if (!audio.src) { try { const u = await (free ? beatPreviewUrl(a) : assetUrl(a)); if (!u) throw new Error('brak adresu'); audio.src = u } catch { releaseHtmlAudio(audio); toast('Nie udało się wczytać bitu. Sprawdź internet i spróbuj ponownie.', true); return } }
    audio.onended = () => setPlaying(false)
    try { await audio.play() } catch { setPlaying(false); releaseHtmlAudio(audio); return }
    setPlaying(true)
  }
  return (
    <div className="list-item" onClick={pickLabel ? undefined : onPick} style={{ cursor: onPick && !pickLabel ? 'pointer' : undefined }}>
      <button className="icon-btn play" onClick={toggle} aria-label={playing ? 'Pauza' : 'Odtwórz'}>{playing ? <Pause size={20} /> : <Play size={20} style={{ marginLeft: 2 }} />}</button>
      <div className="grow">
        <div className="item-title ellipsis">{beatName(a)}</div>
        <div className="item-sub">{beatInfo(a)}{free && a.source === 'catalog' ? ' · odsłuch 30 s' : ''}</div>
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
  const free = useFree()
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [beats] = useData(() => listAssets({ kind: 'beat' }))

  const onFile = async (f?: File) => {
    if (!f) return
    setBusy(true)
    try { const a = await pickAndUploadBeat(f, null); toast(a.meta.existing ? 'Ten bit już jest w Moich bitach' : 'Bit wgrany') } catch (e) { toast(errText(e), true) } finally { setBusy(false); if (file.current) file.current.value = '' }
  }

  if (free) return (
    <div className="screen">
      <TopBar title="Moje bity" />
      <DemoBanner />
      <div className="empty"><div className="big"><Music2 size={30} /></div>
        <p>Własne bity wgrasz w planie BRD Studio. Darmowy utwór zrobisz na bicie z katalogu.</p>
        <button className="btn primary" onClick={() => nav(planPath())}>Zobacz plan</button></div>
    </div>
  )
  return (
    <div className="screen">
      <TopBar title="Moje bity" />
      <DemoBanner />
      <div className="row">
        <button className="btn grow" disabled={busy} onClick={() => file.current?.click()}><Upload size={18} />{busy ? 'Wgrywanie…' : 'Wgraj bit'}</button>
        {BEAT_GEN && <button className="btn primary grow" onClick={() => nav('/generuj')}><Sparkles size={18} />Generuj</button>}
      </div>
      <input ref={file} type="file" accept={BEAT_ACCEPT} hidden onChange={(e) => onFile(e.target.files?.[0])} />

      <div className="section-title">Moje bity</div>
      {!beats?.length && (
        <div className="empty"><div className="big"><Music2 size={30} /></div>Nie masz jeszcze własnych bitów. Wgraj plik MP3/WAV albo wybierz bit z zakładki Katalog.</div>
      )}
      {beats?.map((a) => <BeatRow key={a.id} a={a} onDelete={async () => { if (await ask({ title: 'Usunąć ten bit?', ok: 'Usuń', danger: true })) await deleteAsset(a) }} />)}
    </div>
  )
}
