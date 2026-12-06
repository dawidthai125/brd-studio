// Klip na TikTok / Reels / Shorts (MP4 9:16): okładka, fala, tytuł i mały znak BRD Studio + fragment utworu.
// Wszystko w telefonie, bez serwera:
//  A) WebCodecs (H.264 + AAC) i mp4-muxer – szybciej niż czas rzeczywisty,
//  B) gdy A nie działa: MediaRecorder z obrazem z canvas i dźwiękiem – trwa tyle, ile klip (np. iOS bez AudioEncoder).
import { Muxer, ArrayBufferTarget } from 'mp4-muxer'
import { audioCtx } from './audio'

export const CLIP_W = 720, CLIP_H = 1280, FPS = 30
export interface ClipOptions { audio: AudioBuffer; from: number; seconds: number; title: string; cover: ImageBitmap | null }
export type ClipMethod = 'webcodecs' | 'recorder' | null

const H264 = 'avc1.42E01F' // Baseline 3.1 – 720p, wspierany najszerzej
const recorderMime = () => typeof MediaRecorder !== 'undefined'
  // H.264 + AAC najlepiej (TikTok, Instagram); Opus w MP4 tylko gdy inaczej się nie da
  ? ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4;codecs=avc1.42E01F,opus', 'video/mp4;codecs=avc1,opus', 'video/mp4']
    .find((m) => MediaRecorder.isTypeSupported(m)) ?? null : null

// Która metoda zadziała na tym telefonie (do testu i komunikatu).
export async function clipSupport(): Promise<{ method: ClipMethod; detail: string }> {
  const w = globalThis as unknown as { VideoEncoder?: typeof VideoEncoder; AudioEncoder?: typeof AudioEncoder }
  let v = false, a = false
  try { v = !!w.VideoEncoder && !!(await VideoEncoder.isConfigSupported({ codec: H264, width: CLIP_W, height: CLIP_H, bitrate: 3_000_000, framerate: FPS })).supported } catch { v = false }
  try { a = !!w.AudioEncoder && !!(await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160_000 })).supported } catch { a = false }
  const rec = recorderMime()
  const detail = `VideoEncoder H.264: ${v ? 'tak' : 'nie'}, AudioEncoder AAC: ${a ? 'tak' : 'nie'}, MediaRecorder MP4: ${rec ?? 'nie'}`
  return { method: v && a ? 'webcodecs' : rec ? 'recorder' : null, detail }
}

// ---------- obraz ----------
function wavePeaks(buf: AudioBuffer, from: number, seconds: number, n: number): number[] {
  const d = buf.getChannelData(0), sr = buf.sampleRate, a = Math.floor(from * sr), len = Math.floor(seconds * sr)
  const step = Math.max(1, Math.floor(len / n)), out: number[] = []
  for (let i = 0; i < n; i++) { let m = 0; for (let j = a + i * step; j < Math.min(d.length, a + (i + 1) * step); j += 8) m = Math.max(m, Math.abs(d[j])); out.push(m) }
  const max = Math.max(1e-4, ...out)
  return out.map((v) => v / max)
}
function painter(o: ClipOptions) {
  const c = new OffscreenCanvas(CLIP_W, CLIP_H), g = c.getContext('2d')!
  const bars = wavePeaks(o.audio, o.from, o.seconds, 48)
  const grad = g.createLinearGradient(0, 0, CLIP_W, CLIP_H); grad.addColorStop(0, '#FF2E63'); grad.addColorStop(1, '#FF8A00')
  return (t: number) => {
    g.fillStyle = '#0A0A0F'; g.fillRect(0, 0, CLIP_W, CLIP_H)
    if (o.cover) {
      const s = Math.max(CLIP_W / o.cover.width, CLIP_H / o.cover.height), w = o.cover.width * s, h = o.cover.height * s
      g.drawImage(o.cover, (CLIP_W - w) / 2, (CLIP_H - h) / 2, w, h)
      const sh = g.createLinearGradient(0, CLIP_H * 0.45, 0, CLIP_H); sh.addColorStop(0, 'rgba(10,10,15,0)'); sh.addColorStop(1, 'rgba(10,10,15,.92)')
      g.fillStyle = sh; g.fillRect(0, 0, CLIP_W, CLIP_H)
    } else { g.globalAlpha = 0.35; g.fillStyle = grad; g.fillRect(0, 0, CLIP_W, CLIP_H); g.globalAlpha = 1 }
    // fala z postępem
    const p = Math.min(1, t / o.seconds), bw = (CLIP_W - 96) / bars.length, base = CLIP_H - 330
    bars.forEach((v, i) => {
      const h = 8 + v * 150, x = 48 + i * bw
      g.fillStyle = i / bars.length <= p ? grad : 'rgba(255,255,255,.28)'
      g.beginPath(); g.roundRect(x + 2, base - h / 2, bw - 4, h, 4); g.fill()
    })
    g.fillStyle = '#fff'; g.font = '800 54px system-ui, sans-serif'; g.textAlign = 'left'
    g.fillText(o.title.slice(0, 26), 48, CLIP_H - 180)
    g.font = '600 26px system-ui, sans-serif'; g.fillStyle = 'rgba(255,255,255,.7)'
    const mm = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
    g.fillText(`${mm(t)} / ${mm(o.seconds)}`, 48, CLIP_H - 130)
    // mały znak BRD Studio
    g.font = '800 24px system-ui, sans-serif'; g.textAlign = 'right'; g.fillStyle = 'rgba(255,255,255,.85)'
    g.fillText('BRD STUDIO', CLIP_W - 40, 70)
    return c
  }
}

// fragment utworu 48 kHz stereo z łagodnym wejściem i wyjściem
function slice(buf: AudioBuffer, from: number, seconds: number): Float32Array[] {
  const sr = buf.sampleRate, a = Math.floor(from * sr), n = Math.floor(seconds * sr), fade = Math.floor(0.4 * sr)
  return [0, 1].map((ch) => {
    const d = buf.getChannelData(Math.min(ch, buf.numberOfChannels - 1)), out = new Float32Array(n)
    for (let i = 0; i < n; i++) out[i] = (d[a + i] ?? 0) * Math.min(1, i / fade, (n - i) / fade)
    return out
  })
}
async function resample48(buf: AudioBuffer): Promise<AudioBuffer> {
  if (buf.sampleRate === 48000) return buf
  const c = new OfflineAudioContext(2, Math.ceil(buf.duration * 48000), 48000)
  const s = c.createBufferSource(); s.buffer = buf; s.connect(c.destination); s.start()
  return c.startRendering()
}

// ---------- A) WebCodecs ----------
async function viaWebCodecs(o: ClipOptions, onProgress: (p: number) => void): Promise<Blob> {
  const audio = await resample48(o.audio)
  const muxer = new Muxer({ target: new ArrayBufferTarget(), fastStart: 'in-memory',
    video: { codec: 'avc', width: CLIP_W, height: CLIP_H, frameRate: FPS }, audio: { codec: 'aac', sampleRate: 48000, numberOfChannels: 2 } })
  let err: unknown = null
  const ve = new VideoEncoder({ output: (ch, m) => muxer.addVideoChunk(ch, m), error: (e) => { err = e } })
  ve.configure({ codec: H264, width: CLIP_W, height: CLIP_H, bitrate: 3_000_000, framerate: FPS, avc: { format: 'avc' } })
  const ae = new AudioEncoder({ output: (ch, m) => muxer.addAudioChunk(ch, m), error: (e) => { err = e } })
  ae.configure({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160_000 })
  const pcm = slice(audio, o.from, o.seconds), F = 1024
  for (let i = 0; i < pcm[0].length; i += F) {
    const n = Math.min(F, pcm[0].length - i), data = new Float32Array(n * 2)
    data.set(pcm[0].subarray(i, i + n), 0); data.set(pcm[1].subarray(i, i + n), n)
    const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data })
    ae.encode(ad); ad.close()
  }
  const draw = painter(o), frames = Math.round(o.seconds * FPS)
  for (let f = 0; f < frames; f++) {
    if (err) throw err
    const vf = new VideoFrame(draw(f / FPS), { timestamp: Math.round((f / FPS) * 1e6), duration: Math.round(1e6 / FPS) })
    ve.encode(vf, { keyFrame: f % (FPS * 2) === 0 }); vf.close()
    if (ve.encodeQueueSize > 10) await new Promise((r) => setTimeout(r, 5))
    if (f % 15 === 0) { onProgress(f / frames); await new Promise((r) => setTimeout(r, 0)) }
  }
  await ve.flush(); await ae.flush()
  if (err) throw err
  muxer.finalize()
  return new Blob([muxer.target.buffer], { type: 'video/mp4' })
}

// ---------- B) MediaRecorder (czas rzeczywisty) ----------
async function viaRecorder(o: ClipOptions, onProgress: (p: number) => void): Promise<Blob> {
  const mime = recorderMime()!
  const canvas = document.createElement('canvas'); canvas.width = CLIP_W; canvas.height = CLIP_H
  const g = canvas.getContext('2d')!, draw = painter(o)
  const ctx = audioCtx(), dest = ctx.createMediaStreamDestination()
  const src = ctx.createBufferSource(); src.buffer = o.audio; src.connect(dest)
  const stream = new MediaStream([...canvas.captureStream(FPS).getVideoTracks(), ...dest.stream.getAudioTracks()])
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3_000_000, audioBitsPerSecond: 160_000 })
  const parts: Blob[] = []
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data) }
  const done = new Promise<void>((r) => { rec.onstop = () => r() })
  g.drawImage(draw(0), 0, 0)
  rec.start(500)
  const t0 = ctx.currentTime + 0.1
  src.start(t0, o.from, o.seconds)
  await new Promise<void>((resolve) => {
    const tick = () => {
      const t = ctx.currentTime - t0
      g.drawImage(draw(Math.max(0, t)), 0, 0); onProgress(Math.min(1, t / o.seconds))
      if (t >= o.seconds) resolve(); else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  rec.stop(); await done
  stream.getTracks().forEach((t) => t.stop())
  return new Blob(parts, { type: 'video/mp4' })
}

export async function makeClip(o: ClipOptions, onProgress: (p: number) => void): Promise<{ blob: Blob; method: ClipMethod }> {
  const s = await clipSupport()
  if (!s.method) throw new Error('Ten telefon nie potrafi zapisać filmu MP4 w aplikacji. Zaktualizuj system albo przeglądarkę WebView.')
  if (s.method === 'webcodecs') {
    try { return { blob: await viaWebCodecs(o, onProgress), method: 'webcodecs' } }
    catch (e) { if (!recorderMime()) throw e } // spróbuj drugiej metody
  }
  return { blob: await viaRecorder(o, onProgress), method: 'recorder' }
}
