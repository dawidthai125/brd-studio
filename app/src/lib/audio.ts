import { removeBleed } from './bleed'
import { clipStats, hasClip, isClipped } from './levels'
import { vocalEq } from './spectrum'
// Silnik audio w przeglądarce/WebView: odtwarzanie, nagrywanie z bitem, miks i eksport WAV.
// Nagrywanie: AudioWorklet (WAV bez strat), synchronizacja z bitem co do próbki, kalibracja opóźnienia.

let ctx: AudioContext | null = null
export function audioCtx(): AudioContext {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' })
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

const cache = new Map<string, Promise<AudioBuffer>>()
export function loadBuffer(src: string | Blob): Promise<AudioBuffer> {
  const k = typeof src === 'string' ? src : ''
  if (k && cache.has(k)) return cache.get(k)!
  const p = (async () => {
    const data = typeof src === 'string' ? await (await fetch(src)).arrayBuffer() : await src.arrayBuffer()
    return audioCtx().decodeAudioData(data)
  })()
  if (k) cache.set(k, p)
  return p
}

export function peaks(buf: AudioBuffer, n = 120): number[] {
  const ch = buf.getChannelData(0)
  const step = Math.max(1, Math.floor(ch.length / n))
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    let m = 0
    for (let j = i * step; j < Math.min(ch.length, (i + 1) * step); j += 16) m = Math.max(m, Math.abs(ch[j]))
    out.push(m)
  }
  const max = Math.max(0.0001, ...out)
  return out.map((v) => v / max)
}

export interface MixSettings {
  beatGain: number; vocalGain: number; vocalOffset: number; polish: boolean
  tune: boolean; tuneSpeed: 'natural' | 'hard'; tuneKey: string // 'auto' | 'chromatic' | np. 'E minor'
  duck: boolean // ściszanie bitu pod wokalem
  reverb: number // pogłos wokalu 0–0,5 (udział efektu)
}
export const defaultMix: MixSettings = { beatGain: 0.8, vocalGain: 1, vocalOffset: 0, polish: true, tune: false, tuneSpeed: 'natural', tuneKey: 'auto', duck: true, reverb: 0.12 }

// DynamicsCompressor w Web Audio dodaje stały makeup gain = (1 / wzmocnienie przy 0 dBFS)^0,6. Przy knee 0:
// wzmocnienie przy 0 dBFS = T·(1 − 1/R) dB. Do de-essera musi być skompensowany, inaczej podbija górę pasma.
const makeupDb = (threshold: number, ratio: number) => -0.6 * threshold * (1 - 1 / ratio)
export const BUTTERWORTH_Q_DB = 20 * Math.log10(Math.SQRT1_2) // Q filtrów lowpass/highpass w Web Audio podaje się w dB
const COMPRESSOR_LOOKAHEAD_S = 0.006
const dbGain = (c: BaseAudioContext, db: number) => { const g = c.createGain(); g.gain.value = Math.pow(10, db / 20); return g }

// Prosty łańcuch wokalu: filtr dołu, obecność, kompresja. Ten sam online (odsłuch) i offline (eksport).
function vocalChain(c: BaseAudioContext, input: AudioNode, polish: boolean, vocal: AudioBuffer): AudioNode {
  if (!polish) return input
  const eq = vocalEq(vocal)
  // Q domyślne (1) to w Web Audio 1 dB rezonansu: filtr podbijał 110–200 Hz o ok. 1,9 dB zamiast je łagodnie ściszać.
  const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90; hp.Q.value = BUTTERWORTH_Q_DB
  // EQ dopasowany do głosu (spectrum.ts): cięcie „buczenia” 250–300 Hz tylko gdy go za dużo, obecność 0…+5 dB zależnie od jasności głosu.
  const mud = c.createBiquadFilter(); mud.type = 'peaking'; mud.frequency.value = 280; mud.gain.value = eq.mudDb; mud.Q.value = 1
  const pres = c.createBiquadFilter(); pres.type = 'peaking'; pres.frequency.value = 3500; pres.gain.value = eq.presenceDb; pres.Q.value = 0.8
  const comp = c.createDynamicsCompressor(); comp.threshold.value = -20; comp.ratio.value = 3.5; comp.attack.value = 0.005; comp.release.value = 0.12
  input.connect(hp).connect(mud).connect(pres).connect(comp)
  // De-esser: podział na pasma Linkwitz-Riley 4. rzędu przy 5,5 kHz (suma płaska), kompresja tylko górnego pasma (syczące „s”, „sz”).
  // Uwaga: w Web Audio Q filtrów lowpass/highpass jest w dB – Butterworth (Q 0,707) to 20·log10(0,707) ≈ −3,01 dB.
  // Z Q.value = 0,707 każdy filtr miał rezonans i suma pasm dawała +7 dB przy 5,5 kHz (pomiar Samsung, raport #15).
  const X = 5500, lr = (type: BiquadFilterType) => { const a = c.createBiquadFilter(), b = c.createBiquadFilter(); for (const f of [a, b]) { f.type = type; f.frequency.value = X; f.Q.value = BUTTERWORTH_Q_DB } a.connect(b); return [a, b] as const }
  const [lo1, lo2] = lr('lowpass'), [hi1, hi2] = lr('highpass')
  const ds = c.createDynamicsCompressor(); ds.threshold.value = -32; ds.knee.value = 0; ds.ratio.value = 5; ds.attack.value = 0.001; ds.release.value = 0.06
  const sum = c.createGain()
  // DynamicsCompressor opóźnia sygnał o 6 ms (look-ahead w Chromium/WebKit). Bez takiego samego opóźnienia dolnego pasma
  // suma pasm ma dziury grzebieniowe do −8 dB w okolicy 4,5–6 kHz.
  const align = c.createDelay(0.05); align.delayTime.value = COMPRESSOR_LOOKAHEAD_S
  comp.connect(lo1); lo2.connect(align).connect(sum)
  comp.connect(hi1); hi2.connect(ds).connect(dbGain(c, -makeupDb(-32, 5))).connect(sum)
  return sum
}

// Pogłos: syntetyczna odpowiedź (szum z wybrzmieniem ok. 1,4 s, stereo), wspólna dla odsłuchu i eksportu.
const irCache = new Map<number, AudioBuffer>()
function impulse(c: BaseAudioContext): AudioBuffer {
  const sr = c.sampleRate
  let ir = irCache.get(sr)
  if (ir) return ir
  const len = Math.round(sr * 1.4); ir = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: sr })
  let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 0xffffffff) * 2 - 1
  for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = rnd() * Math.pow(1 - i / len, 3) * (i < sr * 0.012 ? i / (sr * 0.012) : 1) }
  irCache.set(sr, ir); return ir
}

// Ducking: krzywa wzmocnienia bitu (co 20 ms) – −3,5 dB tam, gdzie wokal jest wyraźnie obecny, z łagodnym wejściem/wyjściem.
export const DUCK_DB = -3.5
const STEP = 0.02
const duckCache = new WeakMap<AudioBuffer, Float32Array>()
function vocalActivity(v: AudioBuffer): Float32Array {
  const hit = duckCache.get(v); if (hit) return hit
  const d = v.getChannelData(0), n = Math.round(v.sampleRate * STEP), frames = Math.ceil(d.length / n)
  const rms = new Float32Array(frames)
  let max = 0
  for (let f = 0; f < frames; f++) { let e = 0; const a = f * n, b = Math.min(d.length, a + n); for (let i = a; i < b; i++) e += d[i] * d[i]; rms[f] = Math.sqrt(e / Math.max(1, b - a)); if (rms[f] > max) max = rms[f] }
  const thr = max * 0.1 // −20 dB poniżej najgłośniejszego fragmentu = wokal obecny
  // Krzywa dłuższa od nagrania o przytrzymanie i wyjście, żeby bit nie wracał skokowo, gdy nagranie kończy się w trakcie śpiewu.
  const total = frames + 25, act = new Float32Array(total)
  let hold = 0
  for (let f = 0; f < total; f++) { if (f < frames && rms[f] > thr) hold = 10; act[f] = hold > 0 ? 1 : 0; if (hold > 0) hold-- } // przytrzymanie 200 ms
  for (let f = 1; f < total; f++) act[f] = Math.max(act[f], act[f - 1] * 0.8) // wyjście ok. 100 ms
  for (let f = total - 2; f >= 0; f--) act[f] = Math.max(act[f], act[f + 1] * 0.6) // wejście ok. 40 ms przed wokalem
  duckCache.set(v, act); return act
}
// Krzywa dla bitu od sekundy `from` (czas bitu); wokal zaczyna się w czasie bitu `offset`.
function duckCurve(v: AudioBuffer, offset: number, from: number, beatDur: number, base: number): Float32Array {
  const act = vocalActivity(v), k = Math.pow(10, DUCK_DB / 20), n = Math.max(2, Math.ceil((beatDur - from) / STEP))
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) { const f = Math.floor((from + i * STEP - offset) / STEP); const a = f >= 0 && f < act.length ? act[f] : 0; out[i] = base * (1 - a * (1 - k)) }
  return out
}

// Wspólny graf miksu (odsłuch i eksport): bit (z duckingiem), wokal (łańcuch, suwak, pogłos).
function mixGraph(c: BaseAudioContext, out: AudioNode, beat: AudioBuffer | null, vocal: AudioBuffer | null, mix: MixSettings, t: number, from: number): AudioScheduledSourceNode[] {
  const nodes: AudioScheduledSourceNode[] = []
  if (beat && from < beat.duration) {
    const s = c.createBufferSource(); s.buffer = beat
    const g = c.createGain(); g.gain.value = mix.beatGain
    if (mix.duck && vocal) g.gain.setValueCurveAtTime(duckCurve(vocal, mix.vocalOffset, from, beat.duration, mix.beatGain), t, beat.duration - from)
    s.connect(g).connect(out); s.start(t, from); nodes.push(s)
  }
  if (vocal) {
    const s = c.createBufferSource(); s.buffer = vocal
    const g = c.createGain(); g.gain.value = mix.vocalGain
    vocalChain(c, s, mix.polish, vocal).connect(g).connect(out)
    if (mix.reverb > 0) {
      const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 250; hp.Q.value = BUTTERWORTH_Q_DB
      const cv = c.createConvolver(); cv.normalize = true; cv.buffer = impulse(c)
      const wet = c.createGain(); wet.gain.value = mix.reverb
      g.connect(hp).connect(cv).connect(wet).connect(out)
    }
    const vStart = from - mix.vocalOffset
    if (vStart >= 0) s.start(t, vStart); else s.start(t - vStart, 0)
    nodes.push(s)
  }
  return nodes
}

// Twarde zabezpieczenie wyjścia: nic powyżej ±0,98 (−0,18 dBFS) nie trafia do głośnika.
function safetyClip(c: BaseAudioContext): WaveShaperNode {
  const ws = c.createWaveShaper()
  const n = 4097, curve = new Float32Array(n)
  for (let i = 0; i < n; i++) curve[i] = Math.max(-0.98, Math.min(0.98, (i / (n - 1)) * 2 - 1))
  ws.curve = curve
  return ws
}

// Wokal po łańcuchu „Wygładzenia” (offline) – do pomiaru głośności. Suwak działa za łańcuchem, więc pomiar jest dokładny.
export async function vocalAfterChain(vocal: AudioBuffer, polish: boolean): Promise<Float32Array> {
  if (!polish) return vocal.getChannelData(0)
  const c = new OfflineAudioContext(1, vocal.length, vocal.sampleRate)
  const s = c.createBufferSource(); s.buffer = vocal
  vocalChain(c, s, true, vocal).connect(c.destination); s.start(0)
  return (await c.startRendering()).getChannelData(0)
}

export class Player {
  private nodes: AudioScheduledSourceNode[] = []
  private startedAt = 0
  private offset = 0
  playing = false
  onEnd?: () => void

  play(beat: AudioBuffer | null, vocal: AudioBuffer | null, mix: MixSettings, from = 0) {
    this.stop()
    const c = audioCtx()
    const t = c.currentTime + 0.05
    // Ogranicznik na wyjściu odsłuchu: głośny wokal + bit nie przesterują głośnika (eksport ma osobne ściszenie, fitPeak).
    const out = c.createDynamicsCompressor()
    // Próg −6 dB i atak 1 ms: przy −1 dB / 2 ms kompresor (z automatycznym makeup gain) przepuszczał szczyty do +2 dBFS
    // (pomiar Samsung, suwak 400). Za nim twarde zabezpieczenie na −0,18 dBFS dla resztek przerzutów.
    out.threshold.value = -6; out.knee.value = 0; out.ratio.value = 20; out.attack.value = 0.001; out.release.value = 0.1
    out.connect(safetyClip(c)).connect(c.destination)
    this.nodes = mixGraph(c, out, beat, vocal, mix, t, from)
    // Koniec odtwarzania = koniec wszystkich ścieżek (wokal bywa krótszy niż bit i kończy się pierwszy).
    let left = this.nodes.length
    this.nodes.forEach((n) => { n.onended = () => { if (--left === 0 && this.playing) { this.playing = false; this.offset = 0; this.onEnd?.() } } })
    this.startedAt = t; this.offset = from; this.playing = true
  }
  position(): number { return this.playing ? this.offset + (audioCtx().currentTime - this.startedAt) : this.offset }
  stop() {
    this.nodes.forEach((n) => { n.onended = null; try { n.stop() } catch { /* już zatrzymany */ } })
    this.nodes = []; this.playing = false
  }
}

// Nagrywanie: bit w słuchawkach + mikrofon. Rdzeń to AudioWorklet: surowe próbki (WAV bez strat)
// liczone od tej samej ramki zegara audio, w której startuje bit – synchronizacja co do próbki.
// Pozostaje opóźnienie sprzętu (wyjście + wejście): z kalibracji albo z oszacowania przeglądarki.
const WORKLET = `class BrdRec extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.buf = new Float32Array(4096); this.n = 0; this.at = 0
    this.port.onmessage = (e) => { if (e.data === 'flush') this.flush(); else this.on = e.data } }
  flush() { if (this.n) this.port.postMessage({ at: this.at, d: this.buf.slice(0, this.n) }); this.n = 0 }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (this.on && ch) {
      if (!this.n) this.at = currentFrame
      if (this.n + ch.length > this.buf.length) { this.flush(); this.at = currentFrame }
      this.buf.set(ch, this.n); this.n += ch.length
    }
    return true
  }
}
registerProcessor('brd-rec', BrdRec)`
let workletReady: Promise<void> | null = null
function loadWorklet(c: AudioContext) {
  workletReady ??= c.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })))
  return workletReady
}

const CAL_KEY = 'brd-latency-cal'
const BLEED_KEY = 'brd-remove-bleed'
// Usuwanie bitu z mikrofonu po nagraniu (domyślnie włączone; w słuchawkach i tak nic nie zmienia).
export const removeBleedOn = () => localStorage.getItem(BLEED_KEY) !== 'off'
export const setRemoveBleed = (on: boolean) => localStorage.setItem(BLEED_KEY, on ? 'on' : 'off')
export const calibratedLatency = (): number | null => { const v = Number(localStorage.getItem(CAL_KEY)); return v > 0 ? v : null }

class Capture {
  stream: MediaStream | null = null
  private node: AudioWorkletNode | null = null
  private chunks: { at: number; d: Float32Array }[] = []
  analyser: AnalyserNode | null = null

  async open() {
    // iOS (Safari 16.4+/WKWebView): sesja nagrywania z odtwarzaniem, żeby dźwięk nie szedł do słuchawki rozmów
    const nav = navigator as Navigator & { audioSession?: { type: string } }
    if (nav.audioSession) nav.audioSession.type = 'play-and-record'
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    })
    const c = audioCtx()
    await loadWorklet(c)
    const src = c.createMediaStreamSource(this.stream)
    this.analyser = c.createAnalyser(); this.analyser.fftSize = 1024
    this.node = new AudioWorkletNode(c, 'brd-rec', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' })
    this.node.port.onmessage = (e) => this.chunks.push(e.data)
    const mute = c.createGain(); mute.gain.value = 0
    src.connect(this.analyser); src.connect(this.node).connect(mute).connect(c.destination)
  }
  start() { this.chunks = []; this.node?.port.postMessage(true) }
  // Zwraca próbki od ramki `from` (zegar AudioContext) do końca nagrania.
  async stop(from: number): Promise<Float32Array> {
    this.node?.port.postMessage(false); this.node?.port.postMessage('flush')
    await new Promise((r) => setTimeout(r, 120))
    const end = this.chunks.reduce((m, ch) => Math.max(m, ch.at + ch.d.length), from)
    const out = new Float32Array(Math.max(0, end - from))
    for (const ch of this.chunks) {
      const off = ch.at - from
      if (off + ch.d.length <= 0) continue
      if (off >= 0) out.set(ch.d, off); else out.set(ch.d.subarray(-off), 0)
    }
    return out
  }
  inputLatency(): number {
    const s = this.stream?.getAudioTracks()[0]?.getSettings() as MediaTrackSettings & { latency?: number } | undefined
    return s?.latency ?? 0.01
  }
  close() { this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; this.node?.disconnect(); this.node = null; this.analyser = null }
}

const outLatency = (c: AudioContext) => (c.baseLatency || 0) + ((c as AudioContext & { outputLatency?: number }).outputLatency || 0)

export class Recorder {
  private cap = new Capture()
  private beatNode: AudioBufferSourceNode | null = null
  private t0Frame = 0
  private beatRef: Float32Array | null = null
  latency = 0
  bleedDb = 0 // o ile dB stłumiono bit, który przeniknął z głośnika do mikrofonu (0 = nie było potrzeby)
  clipAt = 0 // czas (performance.now) ostatniego wykrytego przesteru podczas nagrywania
  clipped = false // czy w zapisanym nagraniu jest wyraźny przester

  async open() { await this.cap.open() }

  level(): number {
    if (!this.cap.analyser) return 0
    const d = new Float32Array(this.cap.analyser.fftSize)
    this.cap.analyser.getFloatTimeDomainData(d)
    if (hasClip(d)) this.clipAt = performance.now()
    let s = 0; for (const v of d) s += v * v
    return Math.min(1, Math.sqrt(s / d.length) * 4)
  }

  start(beat: AudioBuffer | null, beatGain: number) {
    if (!this.cap.stream) throw new Error('Mikrofon nie jest otwarty')
    const c = audioCtx()
    const t0 = c.currentTime + 0.15
    this.t0Frame = Math.round(t0 * c.sampleRate)
    this.latency = calibratedLatency() ?? outLatency(c) + this.cap.inputLatency()
    this.cap.start()
    if (beat) {
      const s = c.createBufferSource(); s.buffer = beat
      const g = c.createGain(); g.gain.value = beatGain
      s.connect(g).connect(c.destination); s.start(t0); this.beatNode = s
      // odniesienie do usuwania przecieku: bit w mono z tą samą głośnością
      const ref = new Float32Array(beat.length)
      for (let ch = 0; ch < beat.numberOfChannels; ch++) { const d = beat.getChannelData(ch); for (let i = 0; i < d.length; i++) ref[i] += (d[i] * beatGain) / beat.numberOfChannels }
      this.beatRef = beat.sampleRate === c.sampleRate ? ref : null
    } else this.beatRef = null
  }

  async stop(): Promise<Blob> {
    try { this.beatNode?.stop() } catch { /* koniec bitu */ }
    let pcm = await this.cap.stop(this.t0Frame)
    const c = audioCtx()
    this.bleedDb = 0
    this.clipped = isClipped(clipStats(pcm)) // przed usuwaniem bitu: liczy się to, co wpadło do mikrofonu
    if (removeBleedOn() && this.beatRef && pcm.length > c.sampleRate) {
      await new Promise((r) => setTimeout(r, 30)) // pozwól odświeżyć ekran („Czyszczę…”)
      const r = removeBleed(pcm, this.beatRef, c.sampleRate)
      if (r.applied) { pcm = r.out; this.bleedDb = Math.round(r.removedDb) }
    }
    const buf = new AudioBuffer({ numberOfChannels: 1, length: Math.max(1, pcm.length), sampleRate: c.sampleRate })
    buf.copyToChannel(pcm as Float32Array<ArrayBuffer>, 0)
    return toWav(buf)
  }

  close() { this.cap.close() }
}

// Kalibracja: kliknięcia z głośnika → mikrofon. Mierzy pełne opóźnienie (wyjście + wejście).
export function measureDelay(rec: Float32Array, sr: number, clicks: number[]): number | null {
  // Okno krótsze niż odstęp kliknięć (żeby nie złapać sąsiedniego) i wyraźny odstęp od szumu:
  // przy słabym sygnale lepiej nie podać wyniku niż podać fałszywy.
  const gap = clicks.length > 1 ? clicks[1] - clicks[0] : 1
  const win = Math.min(0.7, gap - 0.05)
  const found: number[] = []
  let noise = 0; const pre = Math.min(rec.length, Math.round(clicks[0] * sr))
  for (let i = 0; i < pre; i++) noise = Math.max(noise, Math.abs(rec[i]))
  for (const t of clicks) {
    const a = Math.round(t * sr), b = Math.min(rec.length, a + Math.round(win * sr))
    let peak = 0; for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(rec[i]))
    if (peak < Math.max(0.02, noise * 6)) continue
    const thr = Math.max(noise * 4, peak * 0.4)
    for (let i = a; i < b; i++) if (Math.abs(rec[i]) >= thr) { found.push((i - a) / sr); break }
  }
  if (found.length < Math.max(5, Math.ceil(clicks.length * 0.6))) return null
  found.sort((x, y) => x - y)
  const med = found[found.length >> 1]
  const close = found.filter((v) => Math.abs(v - med) < 0.003)
  if (close.length < Math.ceil(found.length * 0.75)) return null
  return close.reduce((x, y) => x + y, 0) / close.length
}

export async function calibrateLatency(): Promise<number> {
  const cap = new Capture()
  try {
    await cap.open()
    const c = audioCtx(), sr = c.sampleRate
    const t0 = c.currentTime + 0.3, from = Math.round(t0 * sr)
    const clicks = Array.from({ length: 8 }, (_, i) => 0.6 + i * 0.8)
    cap.start()
    for (const t of clicks) {
      const o = c.createOscillator(); o.frequency.value = 2000
      const g = c.createGain(); g.gain.setValueAtTime(0, t0 + t); g.gain.linearRampToValueAtTime(0.9, t0 + t + 0.0005); g.gain.exponentialRampToValueAtTime(0.001, t0 + t + 0.02)
      o.connect(g).connect(c.destination); o.start(t0 + t); o.stop(t0 + t + 0.03)
    }
    await new Promise((r) => setTimeout(r, (0.3 + clicks[clicks.length - 1] + 0.7) * 1000))
    const rec = await cap.stop(from)
    const d = measureDelay(rec, sr, clicks)
    if (d === null || d < 0.01 || d > 0.65) throw new Error('Nie usłyszałem kliknięć. Zdejmij słuchawki, podgłośnij i spróbuj w ciszy.')
    localStorage.setItem(CAL_KEY, String(d))
    return d
  } finally { cap.close() }
}
export function clearCalibration() { localStorage.removeItem(CAL_KEY) }

export async function renderMix(beat: AudioBuffer | null, vocal: AudioBuffer | null, mix: MixSettings): Promise<AudioBuffer> {
  const sr = 48000
  const dur = Math.max(beat?.duration ?? 0, (vocal?.duration ?? 0) + Math.max(0, mix.vocalOffset)) + 0.5
  const c = new OfflineAudioContext(2, Math.ceil(dur * sr), sr)
  mixGraph(c, c.destination, beat, vocal, mix, 0, 0)
  return c.startRendering()
}

export function toWav(buf: AudioBuffer): Blob {
  const ch = buf.numberOfChannels, len = buf.length, sr = buf.sampleRate
  const out = new DataView(new ArrayBuffer(44 + len * ch * 2))
  const w = (o: number, s: string) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF'); out.setUint32(4, 36 + len * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ')
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true); out.setUint32(24, sr, true)
  out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, len * ch * 2, true)
  const data = Array.from({ length: ch }, (_, i) => buf.getChannelData(i))
  let o = 44
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) {
    const v = Math.max(-1, Math.min(1, data[c][i])); out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2
  }
  return new Blob([out.buffer], { type: 'audio/wav' })
}

// Tryb demo: krótki bit syntezowany lokalnie, żeby dało się przejść całą ścieżkę bez serwera.
export async function synthDemoBeat(bpm: number, minor: boolean, seconds = 32): Promise<Blob> {
  const sr = 44100, c = new OfflineAudioContext(2, sr * seconds, sr)
  const beat = 60 / bpm
  const root = 110 * Math.pow(2, (Math.floor(Math.random() * 7) - 3) / 12)
  const prog = minor ? [0, -4, -7, -2] : [0, 5, 7, -3]
  const master = c.createGain(); master.gain.value = 0.7; master.connect(c.destination)
  const noise = c.createBuffer(1, sr * 0.3, sr); const nd = noise.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1
  for (let t = 0, i = 0; t < seconds; t += beat / 2, i++) {
    const step = i % 8
    if (step === 0 || step === 5) { // stopa
      const o = c.createOscillator(), g = c.createGain()
      o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.25)
      g.gain.setValueAtTime(1, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35)
      o.connect(g).connect(master); o.start(t); o.stop(t + 0.4)
    }
    if (step === 2 || step === 6) { // werbel
      const s = c.createBufferSource(); s.buffer = noise
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800
      const g = c.createGain(); g.gain.setValueAtTime(0.6, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.2)
      s.connect(f).connect(g).connect(master); s.start(t)
    }
    { // hi-hat
      const s = c.createBufferSource(); s.buffer = noise
      const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000
      const g = c.createGain(); g.gain.setValueAtTime(0.18, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05)
      s.connect(f).connect(g).connect(master); s.start(t)
    }
    if (step === 0) { // akord co takt
      const bar = Math.floor(i / 8), semi = prog[bar % 4]
      for (const iv of [0, minor ? 3 : 4, 7]) {
        const o = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter()
        o.type = 'sawtooth'; o.frequency.value = root * 2 * Math.pow(2, (semi + iv) / 12)
        lp.type = 'lowpass'; lp.frequency.value = 1400
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + 0.05); g.gain.linearRampToValueAtTime(0, t + beat * 4)
        o.connect(lp).connect(g).connect(master); o.start(t); o.stop(t + beat * 4)
      }
    }
  }
  return toWav(await c.startRendering())
}

export function fmtTime(s: number): string {
  const m = Math.floor(s / 60), r = Math.floor(s % 60)
  return `${m}:${r.toString().padStart(2, '0')}`
}
