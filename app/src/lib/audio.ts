// Silnik audio w przeglądarce/WebView: odtwarzanie, nagrywanie z bitem, miks i eksport WAV.
// Natywne nagrywanie o niskim opóźnieniu dojdzie w etapie 2 (wtyczki Capacitor).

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
}
export const defaultMix: MixSettings = { beatGain: 0.8, vocalGain: 1, vocalOffset: 0, polish: true, tune: false, tuneSpeed: 'natural', tuneKey: 'auto' }

// Prosty łańcuch wokalu: filtr dołu, obecność, kompresja. Ten sam online (odsłuch) i offline (eksport).
function vocalChain(c: BaseAudioContext, input: AudioNode, polish: boolean): AudioNode {
  if (!polish) return input
  const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90
  const pres = c.createBiquadFilter(); pres.type = 'peaking'; pres.frequency.value = 3500; pres.gain.value = 3; pres.Q.value = 0.8
  const comp = c.createDynamicsCompressor(); comp.threshold.value = -20; comp.ratio.value = 3.5; comp.attack.value = 0.005; comp.release.value = 0.12
  input.connect(hp).connect(pres).connect(comp)
  return comp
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
    const dur = Math.max(beat?.duration ?? 0, (vocal?.duration ?? 0) + mix.vocalOffset)
    if (beat) {
      const s = c.createBufferSource(); s.buffer = beat
      const g = c.createGain(); g.gain.value = mix.beatGain
      s.connect(g).connect(c.destination); s.start(t, from); this.nodes.push(s)
    }
    if (vocal) {
      const s = c.createBufferSource(); s.buffer = vocal
      const g = c.createGain(); g.gain.value = mix.vocalGain
      vocalChain(c, s, mix.polish).connect(g).connect(c.destination)
      const vStart = from - mix.vocalOffset
      if (vStart >= 0) s.start(t, vStart); else s.start(t - vStart, 0)
      this.nodes.push(s)
    }
    const last = this.nodes[this.nodes.length - 1]
    if (last) last.onended = () => { if (this.playing && this.position() >= dur - 0.1) { this.playing = false; this.onEnd?.() } }
    this.startedAt = t; this.offset = from; this.playing = true
  }
  position(): number { return this.playing ? this.offset + (audioCtx().currentTime - this.startedAt) : this.offset }
  stop() {
    this.nodes.forEach((n) => { n.onended = null; try { n.stop() } catch { /* już zatrzymany */ } })
    this.nodes = []; this.playing = false
  }
}

// Nagrywanie: bit w słuchawkach + mikrofon. Zwraca nagranie i szacowane opóźnienie do kompensacji.
export class Recorder {
  private stream: MediaStream | null = null
  private rec: MediaRecorder | null = null
  private chunks: Blob[] = []
  private beatNode: AudioBufferSourceNode | null = null
  private analyser: AnalyserNode | null = null
  latency = 0

  async open() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    })
    const c = audioCtx()
    const src = c.createMediaStreamSource(this.stream)
    this.analyser = c.createAnalyser(); this.analyser.fftSize = 1024
    src.connect(this.analyser)
  }

  level(): number {
    if (!this.analyser) return 0
    const d = new Float32Array(this.analyser.fftSize)
    this.analyser.getFloatTimeDomainData(d)
    let s = 0; for (const v of d) s += v * v
    return Math.min(1, Math.sqrt(s / d.length) * 4)
  }

  start(beat: AudioBuffer | null, beatGain: number) {
    if (!this.stream) throw new Error('Mikrofon nie jest otwarty')
    const c = audioCtx()
    this.chunks = []
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
    this.rec = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined)
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data)
    this.latency = (c.baseLatency || 0) + ((c as AudioContext & { outputLatency?: number }).outputLatency || 0)
    this.rec.start()
    if (beat) {
      const s = c.createBufferSource(); s.buffer = beat
      const g = c.createGain(); g.gain.value = beatGain
      s.connect(g).connect(c.destination); s.start(); this.beatNode = s
    }
  }

  stop(): Promise<Blob> {
    return new Promise((res) => {
      try { this.beatNode?.stop() } catch { /* koniec bitu */ }
      if (!this.rec) return res(new Blob())
      this.rec.onstop = () => res(new Blob(this.chunks, { type: this.rec?.mimeType || 'audio/webm' }))
      this.rec.stop()
    })
  }

  close() { this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; this.analyser = null }
}

export async function renderMix(beat: AudioBuffer | null, vocal: AudioBuffer | null, mix: MixSettings): Promise<AudioBuffer> {
  const sr = 48000
  const dur = Math.max(beat?.duration ?? 0, (vocal?.duration ?? 0) + Math.max(0, mix.vocalOffset)) + 0.5
  const c = new OfflineAudioContext(2, Math.ceil(dur * sr), sr)
  if (beat) {
    const s = c.createBufferSource(); s.buffer = beat
    const g = c.createGain(); g.gain.value = mix.beatGain
    s.connect(g).connect(c.destination); s.start(0)
  }
  if (vocal) {
    const s = c.createBufferSource(); s.buffer = vocal
    const g = c.createGain(); g.gain.value = mix.vocalGain
    vocalChain(c, s, mix.polish).connect(g).connect(c.destination)
    if (mix.vocalOffset >= 0) s.start(mix.vocalOffset); else s.start(0, -mix.vocalOffset)
  }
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
