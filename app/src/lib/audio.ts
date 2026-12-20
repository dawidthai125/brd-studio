import { removeBleed } from './bleed'
import { fillDropouts } from './dropout'
import { clipStats, hasClip, isClipped, isSilent, DEAD } from './levels'
import { vocalEq } from './spectrum'
import { delaySeconds, type DelayDiv, type VocalStyle } from './tracks'
// Silnik audio w przeglądarce/WebView: odtwarzanie, nagrywanie z bitem, miks i eksport WAV.
// Nagrywanie: AudioWorklet (WAV bez strat), synchronizacja z bitem co do próbki, kalibracja opóźnienia.

let ctx: AudioContext | null = null
export function audioCtx(): AudioContext {
  if (!ctx || ctx.state === 'closed') {
    // iOS: sesję ustawiamy PRZED utworzeniem kontekstu – kontekst bierze wtedy właściwą częstotliwość sprzętu.
    const s = (navigator as Nav).audioSession
    if (s && s.type === 'auto') { try { s.type = 'playback' } catch { /* starszy system */ } }
    ctx = new AudioContext({ latencyHint: 'interactive' })
  }
  // iOS: oprócz 'suspended' jest też 'interrupted' (po rozmowie, Siri, innej aplikacji) – wznawiamy każdy stan poza 'running'.
  if ((ctx.state as string) !== 'running') void ctx.resume().catch(() => {})
  return ctx
}

// Wspólne wyjście odsłuchów: wyciszane, gdy ekran jest nagrywany w darmowym utworze (lib/capture.ts).
// Mikrofon i kalibracja idą poza nim, więc nagranie wokalu działa dalej.
let muted = false
let speaker: GainNode | null = null
function output(c: AudioContext): AudioNode {
  if (speaker?.context !== c) { speaker = c.createGain(); speaker.gain.value = muted ? 0 : 1; speaker.connect(c.destination) }
  return speaker
}
export function setOutputMuted(m: boolean) {
  muted = m
  // Krótkie zejście zamiast skoku: skok wzmocnienia w połowie fali daje trzask w nagraniu nagrywarki ekranu.
  if (speaker) {
    const g = speaker.gain, t = speaker.context.currentTime
    g.cancelScheduledValues(t)
    g.setValueAtTime(g.value, t)
    g.linearRampToValueAtTime(m ? 0 : 1, t + (m ? 0.004 : 0.03))
  }
  if (htmlNow) htmlNow.audio.muted = m
}

// Sesja audio iOS (WKWebView 16.4+). Domyślnie Web Audio gra jako „ambient”: przełącznik wyciszenia iPhone'a go ucisza,
// a po nagrywaniu ('play-and-record') dźwięk idzie do słuchawki rozmów – bit jest prawie niesłyszalny.
type Nav = Navigator & { audioSession?: { type: string } }
export function setAudioSession(type: 'playback' | 'play-and-record') {
  const s = (navigator as Nav).audioSession
  if (!s || s.type === type) return
  try { s.type = type } catch { return }
  // Zmiana sesji na iOS przestawia częstotliwość sprzętu (np. 44,1 → 48 kHz). Stary kontekst gra wtedy z przeskokami,
  // zwalnia i przyspiesza – zamykamy go, następne odtwarzanie/nagrywanie dostaje nowy, zgodny ze sprzętem.
  if (ctx) { const old = ctx; ctx = null; workletReady = null; void old.close().catch(() => {}) }
}
// Starszy iOS bez navigator.audioSession: krótki cichy <audio> odtworzony w geście przełącza sesję na odtwarzanie,
// więc Web Audio gra także przy włączonym przełączniku wyciszenia.
let unlockedIOS = false
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && 'ontouchend' in document)
function unlockIOS() {
  if (unlockedIOS || (navigator as Nav).audioSession || !isIOS()) return
  unlockedIOS = true
  const a = new Audio(URL.createObjectURL(toWav(new AudioBuffer({ numberOfChannels: 1, length: 4410, sampleRate: 44100 }))))
  a.setAttribute('playsinline', '')
  void a.play().catch(() => { unlockedIOS = false })
}
// Przed każdym odsłuchem (w geście użytkownika): sesja „odtwarzanie” i wznowiony kontekst.
export function playbackCtx(): AudioContext {
  setAudioSession('playback'); unlockIOS()
  return audioCtx()
}

// Odtwarzacze <audio> (podgląd bitu w katalogu, master): gra tylko jeden naraz, a każdy odsłuch w Web Audio
// i każde nagranie najpierw go zatrzymuje – inaczej stary master/bit grał pod nowe nagranie.
let htmlNow: { audio: HTMLAudioElement; stop: () => void } | null = null
export function claimHtmlAudio(audio: HTMLAudioElement, stop: () => void) {
  if (htmlNow && htmlNow.audio !== audio) htmlNow.stop()
  audio.muted = muted
  htmlNow = { audio, stop }
}
export function releaseHtmlAudio(audio: HTMLAudioElement) { if (htmlNow?.audio === audio) htmlNow = null }
export function stopHtmlAudio() { const n = htmlNow; htmlNow = null; n?.stop() }

const cache = new Map<string, Promise<AudioBuffer>>()
export const LOAD_TIMEOUT_MS = 20000
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((ok, fail) => {
    const t = setTimeout(() => fail(new Error('timeout')), ms)
    p.then((v) => { clearTimeout(t); ok(v) }, (e) => { clearTimeout(t); fail(e) })
  })
}
// cache = false dla nagrań (dużo i duże) – w pamięci zostaje tylko to, co jest w użyciu.
export function loadBuffer(src: string | Blob, keep = true): Promise<AudioBuffer> {
  const k = typeof src === 'string' && keep ? src : ''
  if (k && cache.has(k)) return cache.get(k)!
  const p = (async () => {
    let data: ArrayBuffer
    if (typeof src === 'string') {
      // limit czasu: zawieszone pobieranie nie może trzymać "Wczytuję bit…" bez końca
      const ac = new AbortController()
      const t = setTimeout(() => ac.abort(), LOAD_TIMEOUT_MS)
      try {
        const res = await fetch(src, { signal: ac.signal })
        // iPhone: pliki z telefonu (capacitor://) przychodzą całe, ale bez kodu HTTP – status 0 i ok=false (tools/ios-odczyt.swift).
        // Błąd sieci i tak odrzuca fetch, więc 0 nie oznacza tu nieudanego pobrania.
        if (!res.ok && res.status !== 0) throw new Error(`HTTP ${res.status}`)
        data = await res.arrayBuffer()
      } finally { clearTimeout(t) }
    } else data = await src.arrayBuffer()
    return withTimeout(audioCtx().decodeAudioData(data), LOAD_TIMEOUT_MS)
  })()
  if (k) { cache.set(k, p); p.catch(() => cache.delete(k)) }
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
  style: VocalStyle // preset efektów: 'auto' = dobór z głosu i tempa bitu
  delay: number // delay do tempa bitu 0–0,4
  delayDiv: DelayDiv
  double: number // dubel (podwojenie głównego wokalu) 0–0,6
  harmony: number // harmonie BRD TUNE 0–0,6
  denoise: boolean // „Odszum wokal” (RNNoise w telefonie)
  denoiseAmt: number // siła odszumiania 0–1
  bpm?: number | null // tempo bitu (nie zapisywane – z projektu albo z analizy)
}
export const defaultMix: MixSettings = { beatGain: 0.8, vocalGain: 1, vocalOffset: 0, polish: true, tune: false, tuneSpeed: 'natural', tuneKey: 'auto', duck: true, reverb: 0.12,
  style: 'auto', delay: 0, delayDiv: '1/8', double: 0, harmony: 0, denoise: false, denoiseAmt: 0.8 }

// Dodatkowa ścieżka w miksie (dubel, adliby, chórki, harmonie): gotowy bufor wyrównany do bitu.
export interface MixExtra { buf: AudioBuffer; gain: number; pan: number; send: number; delay?: number }

// DynamicsCompressor w Web Audio dodaje stały makeup gain = (1 / wzmocnienie przy 0 dBFS)^0,6. Przy knee 0:
// wzmocnienie przy 0 dBFS = T·(1 − 1/R) dB. Do de-essera musi być skompensowany, inaczej podbija górę pasma.
const makeupDb = (threshold: number, ratio: number) => -0.6 * threshold * (1 - 1 / ratio)
export const BUTTERWORTH_Q_DB = 20 * Math.log10(Math.SQRT1_2) // Q filtrów lowpass/highpass w Web Audio podaje się w dB
const COMPRESSOR_LOOKAHEAD_S = 0.006
const dbGain = (c: BaseAudioContext, db: number) => { const g = c.createGain(); g.gain.value = Math.pow(10, db / 20); return g }

// Prosty łańcuch wokalu: filtr dołu, obecność, kompresja. Ten sam online (odsłuch) i offline (eksport).
export function vocalChain(c: BaseAudioContext, input: AudioNode, polish: boolean, vocal: AudioBuffer): AudioNode {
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
function mixGraph(c: BaseAudioContext, out: AudioNode, beat: AudioBuffer | null, vocal: AudioBuffer | null, mix: MixSettings, t: number, from: number, extras: MixExtra[] = []): AudioScheduledSourceNode[] {
  const nodes: AudioScheduledSourceNode[] = []
  if (beat && from < beat.duration) {
    const s = c.createBufferSource(); s.buffer = beat
    const g = c.createGain(); g.gain.value = mix.beatGain
    if (mix.duck && vocal) g.gain.setValueCurveAtTime(duckCurve(vocal, mix.vocalOffset, from, beat.duration, mix.beatGain), t, beat.duration - from)
    s.connect(g).connect(out); s.start(t, from); nodes.push(s)
  }
  // wspólny pogłos dla wszystkich wokali
  let rev: AudioNode | null = null
  if (mix.reverb > 0 && (vocal || extras.length)) {
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 250; hp.Q.value = BUTTERWORTH_Q_DB
    const cv = c.createConvolver(); cv.normalize = true; cv.buffer = impulse(c)
    const wet = c.createGain(); wet.gain.value = mix.reverb
    hp.connect(cv).connect(wet).connect(out); rev = hp
  }
  const startVocal = (s: AudioBufferSourceNode, extra = 0) => {
    const vStart = from - mix.vocalOffset - extra
    if (vStart >= 0) s.start(t, vStart); else s.start(t - vStart, 0)
    nodes.push(s)
  }
  if (vocal) {
    const s = c.createBufferSource(); s.buffer = vocal
    const g = c.createGain(); g.gain.value = mix.vocalGain
    vocalChain(c, s, mix.polish, vocal).connect(g).connect(out)
    if (rev) g.connect(rev)
    // delay do tempa bitu: echo z wygasaniem, przycięte pasmo (nie zamula miksu)
    if (mix.delay > 0 && mix.bpm) {
      const dl = c.createDelay(2); dl.delayTime.value = Math.min(1.9, delaySeconds(mix.bpm, mix.delayDiv))
      const fb = c.createGain(); fb.gain.value = 0.32
      const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 400; hp.Q.value = BUTTERWORTH_Q_DB
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4500; lp.Q.value = BUTTERWORTH_Q_DB
      const wet = c.createGain(); wet.gain.value = mix.delay
      g.connect(dl).connect(hp).connect(lp); lp.connect(fb).connect(dl); lp.connect(wet).connect(out)
    }
    // dubel: dwie kopie z lekko pływającym opóźnieniem (12–25 ms), rozsunięte w stereo
    if (mix.double > 0) {
      for (const [base, rate, pan] of [[0.014, 0.53, -0.7], [0.022, 0.71, 0.7]] as const) {
        const dl = c.createDelay(0.1); dl.delayTime.value = base
        const lfo = c.createOscillator(); lfo.frequency.value = rate
        const depth = c.createGain(); depth.gain.value = 0.0025
        lfo.connect(depth).connect(dl.delayTime); lfo.start(t)
        const dg = c.createGain(); dg.gain.value = mix.double * 0.6
        const p = c.createStereoPanner(); p.pan.value = pan
        g.connect(dl).connect(dg).connect(p).connect(out)
        nodes.push(lfo)
      }
    }
    startVocal(s)
  }
  for (const e of extras) {
    const s = c.createBufferSource(); s.buffer = e.buf
    const g = c.createGain(); g.gain.value = mix.vocalGain * e.gain
    const p = c.createStereoPanner(); p.pan.value = e.pan
    s.connect(g).connect(p).connect(out)
    if (rev && e.send > 0) { const sg = c.createGain(); sg.gain.value = e.send; g.connect(sg).connect(rev) }
    startVocal(s, e.delay ?? 0)
  }
  return nodes
}

// Ścieżka po łańcuchu „Wygładzenia” jako gotowy bufor – wiele ścieżek gra potem bez obciążania procesora.
export async function bakeVocal(buf: AudioBuffer, polish: boolean): Promise<AudioBuffer> {
  if (!polish) return buf
  const c = new OfflineAudioContext(1, buf.length, buf.sampleRate)
  const s = c.createBufferSource(); s.buffer = buf
  vocalChain(c, s, true, buf).connect(c.destination); s.start(0)
  return c.startRendering()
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

  play(beat: AudioBuffer | null, vocal: AudioBuffer | null, mix: MixSettings, from = 0, extras: MixExtra[] = []) {
    this.stop(); stopHtmlAudio()
    const c = playbackCtx()
    const t = c.currentTime + 0.05
    // Ogranicznik na wyjściu odsłuchu: głośny wokal + bit nie przesterują głośnika (eksport ma osobne ściszenie, fitPeak).
    const out = c.createDynamicsCompressor()
    // Próg −6 dB i atak 1 ms: przy −1 dB / 2 ms kompresor (z automatycznym makeup gain) przepuszczał szczyty do +2 dBFS
    // (pomiar Samsung, suwak 400). Za nim twarde zabezpieczenie na −0,18 dBFS dla resztek przerzutów.
    out.threshold.value = -6; out.knee.value = 0; out.ratio.value = 20; out.attack.value = 0.001; out.release.value = 0.1
    out.connect(safetyClip(c)).connect(output(c))
    this.nodes = mixGraph(c, out, beat, vocal, mix, t, from, extras)
    // Koniec odtwarzania = koniec wszystkich ścieżek (wokal bywa krótszy niż bit i kończy się pierwszy).
    this.nodes.filter((n) => n instanceof OscillatorNode).forEach((n) => n.stop(t + Math.max(beat?.duration ?? 0, vocal?.duration ?? 0, ...extras.map((e) => e.buf.duration)) - from + 3))
    this.loopLen = 0
    const srcs = this.nodes.filter((n) => n instanceof AudioBufferSourceNode)
    let left = srcs.length
    srcs.forEach((n) => { n.onended = () => { if (--left === 0 && this.playing) { this.playing = false; this.offset = 0; this.onEnd?.() } } })
    this.startedAt = t; this.offset = from; this.playing = true
  }
  // Pętla fragmentu: gotowy fragment miksu gra w kółko; position() liczy czas bitu od `from`.
  private loopLen = 0
  playLoop(buf: AudioBuffer, from: number) {
    this.stop(); stopHtmlAudio()
    const c = playbackCtx(), t = c.currentTime + 0.05
    const s = c.createBufferSource(); s.buffer = buf; s.loop = true
    s.connect(output(c)); s.start(t)
    this.nodes = [s]; this.startedAt = t; this.offset = from; this.loopLen = buf.duration; this.playing = true
  }
  position(): number {
    if (!this.playing) return this.offset
    const el = audioCtx().currentTime - this.startedAt
    return this.offset + (this.loopLen ? el % this.loopLen : el)
  }
  stop() {
    this.nodes.forEach((n) => { n.onended = null; try { n.stop() } catch { /* już zatrzymany */ } try { n.disconnect() } catch { /* już odłączony */ } })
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
      // Przerwa w wejściu (blok bez kanału): nowa paczka, inaczej reszta bieżącej trafiłaby za wcześnie
      if (this.n + ch.length > this.buf.length || currentFrame !== this.at + this.n) { this.flush(); this.at = currentFrame }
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
    setAudioSession('play-and-record')
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    })
    const c = audioCtx()
    // System potrafi wstrzymać kontekst przy zmianie wyjścia dźwięku – bez wznowienia reszta wokalu przepada bez śladu.
    c.onstatechange = () => { if (this.stream && c.state === 'suspended') void c.resume().catch(() => {}) }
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
  close() {
    this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; this.node?.disconnect(); this.node = null; this.analyser = null
    setAudioSession('playback') // po nagraniu dźwięk wraca na głośnik, nie do słuchawki rozmów (iOS)
  }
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
  silent = false // czy w nagraniu nic nie słychać
  dead = false // czy mikrofon w ogóle nie podał sygnału (silent też jest wtedy prawdą)
  dropouts = 0 // ile dziur w wejściu mikrofonu wypełniono w ostatnim nagraniu

  async open() { await this.cap.open() }

  level(): number {
    if (!this.cap.analyser) return 0
    const d = new Float32Array(this.cap.analyser.fftSize)
    this.cap.analyser.getFloatTimeDomainData(d)
    if (hasClip(d)) this.clipAt = performance.now()
    let s = 0; for (const v of d) s += v * v
    return Math.min(1, Math.sqrt(s / d.length) * 4)
  }

  // from: od której sekundy bitu nagrywać (dogrywka); cue: wokal słyszany przed miejscem dogrywki (do sekundy `until`).
  start(beat: AudioBuffer | null, beatGain: number, from = 0, cue?: { buf: AudioBuffer; offset: number; until: number; gain: number }) {
    if (!this.cap.stream) throw new Error('Mikrofon nie jest otwarty')
    // Drugi start tego samego nagrywania (podwójne odliczanie) nie może puścić drugiego bitu.
    this.stopSources(); stopHtmlAudio()
    const c = audioCtx()
    const t0 = c.currentTime + 0.15
    this.t0Frame = Math.round(t0 * c.sampleRate)
    this.latency = calibratedLatency() ?? outLatency(c) + this.cap.inputLatency()
    this.cap.start()
    this.cueNode = null
    if (beat) {
      const s = c.createBufferSource(); s.buffer = beat
      const g = c.createGain(); g.gain.value = beatGain
      s.connect(g).connect(output(c)); s.start(t0, Math.max(0, from)); this.beatNode = s
      // odniesienie do usuwania przecieku: bit w mono z tą samą głośnością, od miejsca startu
      const off = Math.round(Math.max(0, from) * beat.sampleRate)
      const ref = new Float32Array(Math.max(0, beat.length - off))
      for (let ch = 0; ch < beat.numberOfChannels; ch++) { const d = beat.getChannelData(ch); for (let i = 0; i < ref.length; i++) ref[i] += (d[i + off] * beatGain) / beat.numberOfChannels }
      this.beatRef = beat.sampleRate === c.sampleRate ? ref : null
    } else this.beatRef = null
    if (cue && cue.until > from) {
      const s = c.createBufferSource(); s.buffer = cue.buf
      const g = c.createGain(); g.gain.value = cue.gain
      s.connect(g).connect(output(c))
      const at = from - cue.offset
      if (at >= 0) s.start(t0, at); else s.start(t0 - at, 0)
      s.stop(t0 + (cue.until - from)); this.cueNode = s
    }
  }
  private cueNode: AudioBufferSourceNode | null = null

  // Bit i podkład wokalu nagrywania: zatrzymane i odłączone (także przy wyjściu z ekranu w trakcie nagrywania).
  private stopSources() {
    for (const n of [this.beatNode, this.cueNode]) { if (!n) continue; try { n.stop() } catch { /* koniec */ } try { n.disconnect() } catch { /* odłączony */ } }
    this.beatNode = null; this.cueNode = null
  }

  async stop(): Promise<Blob> {
    this.stopSources()
    let pcm = await this.cap.stop(this.t0Frame)
    const c = audioCtx()
    this.dropouts = fillDropouts(pcm, c.sampleRate) // zera z systemu przy nagrywarce ekranu (S23, 39 ms)
    this.bleedDb = 0
    this.clipped = isClipped(clipStats(pcm)) // przed usuwaniem bitu: liczy się to, co wpadło do mikrofonu
    this.silent = isSilent(pcm, c.sampleRate); this.dead = this.silent && isSilent(pcm, c.sampleRate, DEAD)
    if (removeBleedOn() && this.beatRef && pcm.length > c.sampleRate) {
      await new Promise((r) => setTimeout(r, 30)) // pozwól odświeżyć ekran („Czyszczę…”)
      const r = removeBleed(pcm, this.beatRef, c.sampleRate)
      if (r.applied) { pcm = r.out; this.bleedDb = Math.round(r.removedDb) }
    }
    const buf = new AudioBuffer({ numberOfChannels: 1, length: Math.max(1, pcm.length), sampleRate: c.sampleRate })
    buf.copyToChannel(pcm as Float32Array<ArrayBuffer>, 0)
    return toWav(buf)
  }

  close() { this.stopSources(); this.cap.close() }
}

// Filtr górnoprzepustowy 1. rzędu (bez przesunięcia fazy istotnego dla 2 kHz przy pomiarze z dokładnością ~1 ms).
function highpass(x: Float32Array, sr: number, fc: number): Float32Array {
  const rc = 1 / (2 * Math.PI * fc), a = rc / (rc + 1 / sr)
  const y = new Float32Array(x.length); let px = 0, py = 0
  for (let i = 0; i < x.length; i++) { py = a * (py + x[i] - px); px = x[i]; y[i] = py }
  return y
}

// Kalibracja: kliknięcia z głośnika → mikrofon. Mierzy pełne opóźnienie (wyjście + wejście).
export function measureDelay(rec: Float32Array, sr: number, clicks: number[]): number | null {
  // Okno krótsze niż odstęp kliknięć (żeby nie złapać sąsiedniego) i wyraźny odstęp od szumu:
  // przy słabym sygnale lepiej nie podać wyniku niż podać fałszywy.
  // Odstępy kliknięć są nierówne (losowe 0–60 ms): artefakty okresowe bufora nie układają się wtedy w stałe „opóźnienie” (B5, #75).
  let gap = 1; for (let i = 1; i < clicks.length; i++) gap = Math.min(gap, clicks[i] - clicks[i - 1])
  const win = Math.min(0.7, gap - 0.05)
  // Fizycznie możliwe opóźnienie głośnik → mikrofon: 10–650 ms. Skoki tuż przy zaplanowanym kliknięciu (~0 ms) to artefakt,
  // nie dźwięk z głośnika – na T65 7 z 8 kliknięć miało takiego kandydata i głosowanie wybierało 0 ms (B5, #75).
  const dMin = 0.01, dMax = 0.65
  // Obwiednia energii (średnia kwadratów z 1 ms), nie pojedyncze próbki: pojedynczy szczyt szumu nie przekracza progu
  // przy cichym mikrofonie, a przy przesterowanym głośniku (maks. głośność) początek kliknięcia nie „skacze” (B5).
  const L = Math.max(8, Math.round(sr * 0.001))
  const env = new Float32Array(rec.length); let acc = 0
  for (let i = 0; i < rec.length; i++) { acc += rec[i] * rec[i]; if (i >= L) acc -= rec[i - L] * rec[i - L]; env[i] = Math.max(0, acc) / L }
  const p90 = (from: number, to: number) => {
    const v = Array.from(env.subarray(Math.max(0, from), Math.max(Math.max(0, from), Math.min(rec.length, to)))).sort((x, y) => x - y)
    return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * 0.9))] : Infinity
  }
  // Szum = 90. percentyl obwiedni (nie maksimum: trzask startu mikrofonu, #74) przed 1. kliknięciem, z pominięciem początku,
  // oraz w ciszy między kliknięciami (po ich wybrzmieniu); bierzemy niższy. Na T65 przy głośności 18/25 przed 1. kliknięciem
  // trwał dźwięk startu wyjścia i próg był za wysoki (B5, #75).
  const pre = Math.min(rec.length, Math.round((clicks[0] - 0.02) * sr))
  const skip = clicks[0] >= 1 ? 0.5 : 0.15
  const s0 = Math.min(Math.max(L, Math.round(skip * sr)), Math.max(L, pre - Math.round(0.1 * sr)))
  const gaps: number[] = []
  for (let i = 0; i + 1 < clicks.length; i++) {
    const f = Math.round((clicks[i] + dMax + 0.04) * sr), t = Math.round((clicks[i + 1] - 0.02) * sr)
    if (t - f >= Math.round(0.03 * sr)) gaps.push(p90(f, t))
  }
  gaps.sort((x, y) => x - y)
  const gapNoise = gaps.length ? gaps[Math.floor(gaps.length / 2)] : Infinity
  let noise = Math.min(p90(s0, pre), gapNoise); if (!Number.isFinite(noise)) noise = 0
  // Każde kliknięcie daje kilku kandydatów (osobne skoki obwiedni w oknie), nie tylko pierwszy skok:
  // na T65 wcześniejsze skoki szumu brały górę i wynik był odrzucany, choć prawdziwe kliknięcia zgadzały się co do 1 ms (B5).
  // Kandydat musi mieć co najmniej 30% energii najsilniejszego skoku w oknie: słabe, powtarzalne skoki (artefakty)
  // dały na T65 fałszywe 100 ms bez ostrzeżenia (B5, #75).
  const cands: number[][] = []
  for (const t of clicks) {
    const a = Math.round(t * sr), lo = Math.min(rec.length, a + Math.round(dMin * sr)), b = Math.min(rec.length, a + Math.round(Math.min(win, dMax + 0.02) * sr))
    let peak = 0; for (let i = lo; i < b; i++) peak = Math.max(peak, env[i])
    const list: number[] = []
    // Progi względem szumu (energia: ×9 ≈ ×3 amplitudy), nie bezwzględne: cichy mikrofon też ma przejść.
    if (peak >= Math.max(1e-8, noise * 9)) {
      const thr = Math.max(noise * 4, peak * 0.1)
      for (let i = lo; i < b; i++) {
        if (env[i] < thr) continue
        // skok obwiedni: [i, j); początek = pierwsza próbka ≥ 30% jego szczytu (bez wpływu wcześniejszego szumu)
        let j = i, top = 0; while (j < b && env[j] >= thr) top = Math.max(top, env[j++])
        let k = i; while (k < j && env[k] < top * 0.3) k++
        // obwiednia z okna [i-L+1, i] – początek kliknięcia przesunięty o ok. pół okna
        const d = (k - a - L / 2) / sr
        if (top >= Math.max(1e-8, noise * 9, peak * 0.3) && d >= dMin && d <= dMax) list.push(d)
        i = j
      }
    }
    cands.push(list)
  }
  // Głosowanie: opóźnienie, przy którym najwięcej kliknięć ma kandydata w ±4 ms (szum jest losowy, kliknięcia nie).
  let best: number[] = []
  for (const c of cands.flat()) {
    const hits: number[] = []
    for (const list of cands) {
      let h = NaN; for (const v of list) if (Math.abs(v - c) <= 0.004 && !(Math.abs(v - c) >= Math.abs(h - c))) h = v
      if (!Number.isNaN(h)) hits.push(h)
    }
    const m = hits.reduce((x, y) => x + y, 0) / (hits.length || 1), bm = best.reduce((x, y) => x + y, 0) / (best.length || 1)
    if (hits.length > best.length || (hits.length === best.length && m < bm)) best = hits // remis: wcześniejsze (dźwięk bezpośredni, nie odbicie)
  }
  // Druga grupa (≥2 kliknięcia) co najmniej 30 ms od zwycięskiej: opóźnienie skoczyło w trakcie nagrania
  // (np. o jeden bufor 80 ms na T65, #76) – wynik niepewny. Liczą się tylko kliknięcia BEZ trafienia w zwycięskiej
  // grupie: odbicia/odstające kandydaty przy kliknięciach, które trafiły wynik, to nie skok (fałszywy alarm, T65 #77: 8/8 i alt 2).
  const bm = best.reduce((x, y) => x + y, 0) / (best.length || 1)
  const off = cands.filter((list) => !list.some((v) => Math.abs(v - bm) <= 0.004))
  let alt = 0
  for (const c of off.flat()) {
    if (Math.abs(c - bm) < 0.03) continue
    let n = 0
    for (const list of off) if (list.some((v) => Math.abs(v - c) <= 0.004)) n++
    alt = Math.max(alt, n)
  }
  lastCal = { noise: Math.sqrt(noise), found: cands.map((l) => l.length ? Math.round(l[0] * 1000) : -1).filter((v) => v >= 0), hits: best.length, alt }
  if (best.length < Math.max(4, Math.ceil(clicks.length / 2))) return null
  return best.reduce((x, y) => x + y, 0) / best.length
}
// Diagnostyka ostatniej kalibracji (w komunikacie błędu, do raportów z testów).
let lastCal: { noise: number; found: number[]; hits: number; alt: number } = { noise: 0, found: [], hits: 0, alt: 0 }

// Kalibracja; gdy wynik niepewny (dwie grupy opóźnień w jednym nagraniu), jedna automatyczna powtórka.
export async function calibrateLatency(): Promise<number> {
  uncertain = false
  const d = await calibrateOnce()
  if (lastCal.alt < 2) return d
  try { const d2 = await calibrateOnce(); uncertain = lastCal.alt >= 2; return d2 } catch { localStorage.setItem(CAL_KEY, String(d)); uncertain = true; return d }
}
// true, gdy zapisany wynik i tak był niepewny (po powtórce nadal dwie grupy albo powtórka nieudana)
let uncertain = false
export const calibrationUncertain = () => uncertain

async function calibrateOnce(): Promise<number> {
  const cap = new Capture()
  try {
    await cap.open()
    const c = audioCtx(), sr = c.sampleRate
    const t0 = c.currentTime + 0.3, from = Math.round(t0 * sr)
    // 1. kliknięcie po 1 s (wyjście audio zdąży się ustabilizować), odstępy 0,8 s + losowe 0–60 ms (B5, #75)
    const clicks = Array.from({ length: 8 }, (_, i) => 1.0 + i * 0.8 + (i ? Math.random() * 0.06 : 0))
    cap.start()
    for (const t of clicks) {
      const o = c.createOscillator(); o.frequency.value = 2000
      const g = c.createGain(); g.gain.setValueAtTime(0, t0 + t); g.gain.linearRampToValueAtTime(1, t0 + t + 0.0005); g.gain.exponentialRampToValueAtTime(0.001, t0 + t + 0.02)
      o.connect(g).connect(c.destination); o.start(t0 + t); o.stop(t0 + t + 0.03)
    }
    await new Promise((r) => setTimeout(r, (0.3 + clicks[clicks.length - 1] + 0.7) * 1000))
    const rec = highpass(await cap.stop(from), sr, 700) // bez buczenia i przesunięcia DC: kliknięcia 2 kHz wyraźniej nad szumem
    let peak = 0; for (let i = 0; i < rec.length; i++) peak = Math.max(peak, Math.abs(rec[i]))
    if (peak < 0.0005) throw new Error('Mikrofon nic nie słyszy. Podgłośnij multimedia (przyciskiem głośności) i sprawdź dostęp do mikrofonu.')
    const d = measureDelay(rec, sr, clicks)
    if (d === null || d < 0.01 || d > 0.65) {
      const diag = ` (kod: ${Math.round(peak * 1000)}/${Math.round(lastCal.noise * 10000)}/${lastCal.found.join(',') || '-'}/${lastCal.hits})`
      // Głośny sygnał, a wynik niespójny: rada „podgłośnij” nie pomoże (B5, maks. głośność na T65).
      if (peak > 0.3) throw new Error('Kliknięcia są za głośne albo odbijają się w pomieszczeniu. Ścisz multimedia o kilka kroków i spróbuj ponownie.' + diag)
      throw new Error('Nie usłyszałem kliknięć. Podgłośnij multimedia przyciskiem głośności, zdejmij słuchawki i spróbuj w ciszy.' + diag)
    }
    localStorage.setItem(CAL_KEY, String(d))
    return d
  } finally { cap.close() }
}
// Kod diagnostyczny ostatniej kalibracji, także udanej (do raportów z testów).
export const calibrationCode = () => `${Math.round(lastCal.noise * 10000)}/${lastCal.found.join(',') || '-'}/${lastCal.hits}/${lastCal.alt}`
export function clearCalibration() { localStorage.removeItem(CAL_KEY) }

export async function renderMix(beat: AudioBuffer | null, vocal: AudioBuffer | null, mix: MixSettings, extras: MixExtra[] = [], range?: { from: number; to: number }): Promise<AudioBuffer> {
  const sr = 48000
  const dur = range ? range.to - range.from : Math.max(beat?.duration ?? 0, ...[vocal, ...extras.map((e) => e.buf)].map((b) => (b?.duration ?? 0) + Math.max(0, mix.vocalOffset))) + 0.5
  const c = new OfflineAudioContext(2, Math.max(1, Math.ceil(dur * sr)), sr)
  // w pętli też ogranicznik jak w odsłuchu (fragment gra bez dalszej obróbki)
  let out: AudioNode = c.destination
  if (range) { const lim = c.createDynamicsCompressor(); lim.threshold.value = -6; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.1; lim.connect(c.destination); out = lim }
  const nodes = mixGraph(c, out, beat, vocal, mix, 0, range?.from ?? 0, extras)
  nodes.filter((n) => n instanceof OscillatorNode).forEach((n) => n.stop(dur))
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

// Test wydajności telefonu: N ścieżek wokalu po `seconds` s – przygotowanie każdej (łańcuch „Wygładzenia”)
// i złożenie miksu. Mierzy czas i sprawdza, czy pamięć wystarcza. speed = ile razy szybciej niż czas rzeczywisty.
export interface PerfResult { tracks: number; seconds: number; bakeS: number; mixS: number; speed: number; mb: number }
export async function perfTracks(tracks: number, seconds = 180): Promise<PerfResult> {
  const sr = 48000, len = sr * seconds
  const src = new AudioBuffer({ numberOfChannels: 1, length: len, sampleRate: sr })
  const d = src.getChannelData(0)
  for (let i = 0; i < len; i++) d[i] = 0.3 * Math.sin((2 * Math.PI * (180 + (i % 7)) * i) / sr) * (0.5 + 0.5 * Math.sin((2 * Math.PI * 2 * i) / sr)) + 0.02 * (Math.random() - 0.5)
  const t0 = performance.now()
  const extras: MixExtra[] = []
  for (let k = 0; k < tracks; k++) {
    extras.push({ buf: await bakeVocal(src, true), gain: 0.6, pan: ((k % 5) - 2) / 3, send: 1 })
    await new Promise((r) => setTimeout(r, 0))
  }
  const t1 = performance.now()
  await renderMix(null, src, { ...defaultMix, reverb: 0.15, double: 0.3, delay: 0.1, bpm: 120 }, extras)
  const t2 = performance.now()
  const bakeS = (t1 - t0) / 1000, mixS = (t2 - t1) / 1000
  return { tracks, seconds, bakeS: Math.round(bakeS * 10) / 10, mixS: Math.round(mixS * 10) / 10, speed: Math.round((seconds / Math.max(0.01, mixS)) * 10) / 10,
    mb: Math.round(((tracks + 1) * len * 4 + 2 * (len + sr) * 4) / 1e6) }
}

export function fmtTime(s: number): string {
  const m = Math.floor(s / 60), r = Math.floor(s % 60)
  return `${m}:${r.toString().padStart(2, '0')}`
}
