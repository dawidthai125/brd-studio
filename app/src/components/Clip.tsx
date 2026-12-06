// Okno „Klip na TikTok / Reels / Shorts”: fragment mastera, okładka, zapis MP4 (w telefonie, bez limitu).
import { useEffect, useRef, useState } from 'react'
import { Image as ImageIcon, Loader2, Film } from 'lucide-react'
import { clipSupport, makeClip } from '../lib/clip'
import { fmtTime } from '../lib/audio'
import { Sheet, errText, useToast } from './ui'

export function ClipSheet({ open, onClose, audio, title, onSave }: {
  open: boolean; onClose: () => void; audio: AudioBuffer | null; title: string; onSave: (b: Blob, name: string) => Promise<void>
}) {
  const toast = useToast()
  const [len, setLen] = useState(30)
  const [from, setFrom] = useState(0)
  const [cover, setCover] = useState<ImageBitmap | null>(null)
  const [busy, setBusy] = useState<number | null>(null)
  const [support, setSupport] = useState<string>('')
  const img = useRef<HTMLInputElement>(null)
  const dur = audio?.duration ?? 0
  const seconds = Math.min(len, Math.max(5, Math.floor(dur)))
  useEffect(() => { if (open) void clipSupport().then((s) => setSupport(s.method ? '' : s.detail)) }, [open])
  useEffect(() => { if (from + seconds > dur) setFrom(Math.max(0, dur - seconds)) }, [seconds, dur]) // eslint-disable-line react-hooks/exhaustive-deps
  const make = async () => {
    if (!audio) return
    setBusy(0)
    try {
      const { blob } = await makeClip({ audio, from, seconds, title, cover }, (p) => setBusy(p))
      await onSave(blob, `${title || 'BRD'} - klip.mp4`)
      onClose()
    } catch (e) { toast(errText(e), true) } finally { setBusy(null) }
  }
  return (
    <Sheet open={open} onClose={() => busy == null && onClose()}>
      <h2 style={{ margin: '0 0 6px', fontSize: 20 }}>Klip na TikTok, Reels, Shorts</h2>
      <p className="small muted" style={{ marginTop: 0 }}>Film pionowy MP4 z fragmentem numeru, falą i okładką. Powstaje w telefonie.</p>
      <div className="seg" style={{ marginBottom: 10 }}>
        {[15, 30, 45, 60].map((s) => <button key={s} className={len === s ? 'on' : ''} onClick={() => setLen(s)}>{s} s</button>)}
      </div>
      <div className="slider-row"><span className="small muted">Od</span>
        <input type="range" min={0} max={Math.max(0, dur - seconds)} step={0.5} value={from} onChange={(e) => setFrom(+e.target.value)} />
        <span className="small">{fmtTime(from)}–{fmtTime(from + seconds)}</span></div>
      <input ref={img} type="file" accept="image/*" hidden onChange={async (e) => {
        const f = e.target.files?.[0]; if (img.current) img.current.value = ''
        if (f) try { setCover(await createImageBitmap(f)) } catch { toast('Nie udało się wczytać zdjęcia', true) }
      }} />
      <button className="btn block" style={{ marginTop: 6 }} onClick={() => img.current?.click()}><ImageIcon size={18} />{cover ? 'Zmień okładkę' : 'Dodaj okładkę (zdjęcie)'}</button>
      {support && <p className="small" style={{ color: '#FF5A5A' }}>Ten telefon nie zapisze MP4 w aplikacji ({support}).</p>}
      <div className="spacer" />
      <button className="btn primary block" disabled={!audio || busy != null || !!support} onClick={() => void make()}>
        {busy != null ? <><Loader2 size={18} className="spin" />Tworzę klip… {Math.round(busy * 100)}%</> : <><Film size={18} />Zrób klip ({seconds} s)</>}</button>
    </Sheet>
  )
}
