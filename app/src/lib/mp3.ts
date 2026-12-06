// MP3 zamiast WAV (decyzja Dawida 6.12.2026): nagrania, miksy, mastery i kopie projektów zajmują ok. 10× mniej.
// MP3 dokłada na początku ciszę (opóźnienie kodera i dekodera). Mierzymy ją raz na telefonie (impuls → MP3 → dekoder
// tego urządzenia) i usuwamy przy kodowaniu, więc po odczycie nagranie leży dokładnie tam, gdzie WAV – bez przesunięć.
import { audioCtx } from './audio'

export const KBPS_VOCAL = 128 // podejścia (mono)
export const KBPS_MIX = 192 // miks, master, bit (stereo)

let worker: Worker | null = null
let seq = 0
const waiting = new Map<number, { res: (b: Uint8Array[]) => void; rej: (e: Error) => void; prog?: (p: number) => void }>()
function getWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./mp3.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (e: MessageEvent<{ id: number; parts?: Uint8Array[]; progress?: number; error?: string }>) => {
    const w = waiting.get(e.data.id); if (!w) return
    if (e.data.progress != null) { w.prog?.(e.data.progress); return }
    waiting.delete(e.data.id)
    if (e.data.error) w.rej(new Error(e.data.error)); else w.res(e.data.parts!)
  }
  worker.onerror = (e) => { waiting.forEach((w) => w.rej(new Error(e.message || 'mp3_worker'))); waiting.clear(); worker = null }
  return worker
}
function encodeRaw(channels: Float32Array[], sampleRate: number, kbps: number, prog?: (p: number) => void): Promise<Uint8Array[]> {
  const id = ++seq
  return new Promise((res, rej) => {
    waiting.set(id, { res, rej, prog })
    getWorker().postMessage({ id, channels, sampleRate, kbps })
  })
}

// Opóźnienie MP3 (w próbkach) dla danej częstotliwości – mierzone na tym urządzeniu, zapamiętane.
const delayKey = (sr: number, ch: number) => `brd-mp3-delay-v1-${sr}-${ch}`
export async function mp3Delay(sampleRate: number, ch = 1): Promise<number> {
  const k = delayKey(sampleRate, ch), saved = localStorage.getItem(k)
  if (saved != null) return Number(saved)
  const n = sampleRate, at = Math.round(sampleRate * 0.25)
  const x = new Float32Array(n); for (let i = 0; i < 8; i++) x[at + i] = 0.9 * (1 - i / 8)
  const parts = await encodeRaw(Array.from({ length: ch }, () => x), sampleRate, ch > 1 ? KBPS_MIX : KBPS_VOCAL)
  const ab = await new Blob(parts as BlobPart[]).arrayBuffer()
  const dec = await audioCtx().decodeAudioData(ab)
  // dekoder może przeskalować częstotliwość – mierzymy w próbkach źródła
  const d = dec.getChannelData(0), scale = sampleRate / dec.sampleRate
  let best = 0, bi = 0
  for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > best) { best = v; bi = i } }
  const delay = Math.round(bi * scale) - at
  const ok = best > 0.2 && delay > -4000 && delay < 8000
  const v = ok ? delay : 1105 // typowe opóźnienie LAME (576 + 529), gdy pomiar się nie uda
  localStorage.setItem(k, String(v))
  return v
}

// AudioBuffer → MP3 bez przesunięcia w czasie.
export async function toMp3(buf: AudioBuffer, kbps = buf.numberOfChannels > 1 ? KBPS_MIX : KBPS_VOCAL, prog?: (p: number) => void): Promise<Blob> {
  const ch = Math.min(2, buf.numberOfChannels), sr = buf.sampleRate
  const delay = await mp3Delay(sr, ch)
  const chans = Array.from({ length: ch }, (_, i) => {
    const src = buf.getChannelData(i)
    if (delay >= 0) return src.slice(Math.min(delay, src.length))
    const o = new Float32Array(src.length - delay); o.set(src, -delay); return o
  })
  const parts = await encodeRaw(chans, sr, kbps, prog)
  return new Blob(parts as BlobPart[], { type: 'audio/mpeg' })
}

// Dowolny plik audio (np. stary WAV) → MP3. Pliki już skompresowane zostawiamy bez zmian.
export async function fileToMp3(blob: Blob, kbps?: number): Promise<Blob> {
  if (/mpeg|mp3|mp4|aac|ogg/.test(blob.type)) return blob
  const buf = await audioCtx().decodeAudioData(await blob.arrayBuffer())
  return toMp3(buf, kbps)
}

export const isMp3 = (mime: string) => /mpeg|mp3/.test(mime)
