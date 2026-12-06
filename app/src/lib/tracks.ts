// Ścieżki wokalu: składanie podejść (comping / dogrywki), przygotowanie ścieżek do miksu,
// tempo bitu, automatyczny dobór efektów (presety) i test wydajności telefonu.
import { trackPitch, psola, toMono, type Key } from './tune'

const XFADE = 0.02 // s – przejście na granicy dogrywki

// Fragment nagrania: `at` = czas bitu, w którym zaczyna się pierwsza próbka; `latency` = opóźnienie sprzętu do odjęcia.
export interface Piece { buf: AudioBuffer; at: number; latency: number; range?: { from: number; to: number } }

// Składa ścieżkę: pełne podejście (bazowe) + dogrywki w swoich zakresach (późniejsza wygrywa).
// Wynik zaczyna się w czasie bitu 0 i ma już odjęte opóźnienie sprzętu.
export function compose(base: Piece | null, punches: Piece[], sr: number): AudioBuffer | null {
  if (!base && !punches.length) return null
  const endOf = (p: Piece) => (p.range ? Math.min(p.range.to, p.at + p.buf.duration - p.latency) : p.at + p.buf.duration - p.latency)
  const dur = Math.max(0.1, ...[base, ...punches].filter(Boolean).map((p) => endOf(p!)))
  const out = new Float32Array(Math.ceil(dur * sr))
  const read = (p: Piece, t: number) => {
    const d = p.buf.getChannelData(0), i = (t - p.at + p.latency) * p.buf.sampleRate
    const k = Math.floor(i); if (k < 0 || k + 1 >= d.length) return 0
    const f = i - k; return d[k] * (1 - f) + d[k + 1] * f
  }
  if (base) for (let n = 0; n < out.length; n++) out[n] = read(base, n / sr)
  for (const p of punches) {
    const a = Math.max(0, p.range ? p.range.from : p.at), b = Math.min(dur, endOf(p))
    if (b <= a) continue
    const n0 = Math.floor((a - XFADE) * sr), n1 = Math.ceil((b + XFADE) * sr)
    for (let n = Math.max(0, n0); n < Math.min(out.length, n1); n++) {
      const t = n / sr
      // waga dogrywki: 0 → 1 na wejściu, 1 → 0 na wyjściu (równa moc)
      const w = t < a ? (t - (a - XFADE)) / XFADE : t > b ? 1 - (t - b) / XFADE : 1
      const g = Math.sin((Math.max(0, Math.min(1, w)) * Math.PI) / 2)
      out[n] = out[n] * Math.cos((Math.max(0, Math.min(1, w)) * Math.PI) / 2) + read(p, t) * g
    }
  }
  const buf = new AudioBuffer({ numberOfChannels: 1, length: out.length, sampleRate: sr })
  buf.copyToChannel(out, 0)
  return buf
}

// ---------- tempo bitu ----------
// Obwiednia energii (10 ms) → różnice dodatnie (uderzenia) → autokorelacja w zakresie 70–180 BPM.
export function estimateBpm(buf: AudioBuffer): number | null {
  const x = toMono(Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i)))
  const sr = buf.sampleRate, hop = Math.round(sr * 0.01)
  const len = Math.min(x.length, sr * 60) // wystarczy minuta
  const env: number[] = []
  for (let i = 0; i + hop < len; i += hop) { let e = 0; for (let j = i; j < i + hop; j++) e += x[j] * x[j]; env.push(Math.log(1e-9 + e)) }
  const on = env.map((v, i) => (i ? Math.max(0, v - env[i - 1]) : 0))
  const mean = on.reduce((a, b) => a + b, 0) / Math.max(1, on.length)
  const o = on.map((v) => v - mean)
  let best = 0, bestLag = 0
  for (let lag = Math.round(6000 / 180); lag <= Math.round(6000 / 70); lag++) {
    let s = 0; for (let i = lag; i < o.length; i++) s += o[i] * o[i - lag]
    if (s > best) { best = s; bestLag = lag }
  }
  if (!bestLag || best <= 0) return null
  let bpm = 6000 / bestLag
  while (bpm < 70) bpm *= 2
  while (bpm > 180) bpm /= 2
  return Math.round(bpm)
}

// ---------- presety (styl wokalu) ----------
export type VocalStyle = 'auto' | 'rap' | 'trap' | 'melodic' | 'rnb'
export type DelayDiv = '1/4' | '1/8' | '1/4.'
export interface FxSettings { reverb: number; delay: number; delayDiv: DelayDiv; double: number; harmony: number }
export const STYLE_NAMES: Record<Exclude<VocalStyle, 'auto'>, string> = { rap: 'Rap', trap: 'Trap', melodic: 'Melodyjnie', rnb: 'R&B' }
export const STYLES: Record<Exclude<VocalStyle, 'auto'>, FxSettings> = {
  rap: { reverb: 0.06, delay: 0.06, delayDiv: '1/8', double: 0.2, harmony: 0 },
  trap: { reverb: 0.1, delay: 0.14, delayDiv: '1/8', double: 0.35, harmony: 0 },
  melodic: { reverb: 0.2, delay: 0.16, delayDiv: '1/4.', double: 0.3, harmony: 0.25 },
  rnb: { reverb: 0.24, delay: 0.12, delayDiv: '1/4', double: 0.25, harmony: 0.3 },
}
export const delaySeconds = (bpm: number, div: DelayDiv) => (60 / bpm) * (div === '1/4' ? 1 : div === '1/8' ? 0.5 : 0.75)

// Analiza głosu: ile nagrania to śpiew (dłużej trzymane dźwięki o stałej wysokości), a ile rap.
export async function sungRatio(vocal: AudioBuffer): Promise<number> {
  const sr = vocal.sampleRate
  const x = vocal.getChannelData(0).subarray(0, Math.min(vocal.length, sr * 90))
  const tr = await trackPitch(x, sr)
  const frameS = tr.hop / tr.sr
  let voiced = 0, held = 0, run = 0
  const flush = () => { if (run * frameS >= 0.18) held += run; run = 0 }
  for (let k = 1; k < tr.f0.length; k++) {
    const f = tr.f0[k], p = tr.f0[k - 1]
    if (f > 0) voiced++
    if (f > 0 && p > 0 && Math.abs(12 * Math.log2(f / p)) < 0.35) run++; else flush()
  }
  flush()
  return voiced ? held / voiced : 0
}

// Automatyczny dobór stylu z głosu i tempa bitu.
export function autoStyle(sung: number, bpm: number | null): Exclude<VocalStyle, 'auto'> {
  if (sung >= 0.45) return bpm && bpm < 95 ? 'rnb' : 'melodic'
  if (bpm && bpm >= 125) return 'trap'
  return 'rap'
}

// ---------- harmonie (BRD TUNE) ----------
const SCALE = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] }
// Drugi głos: tercja w skali bitu nad śpiewaną nutą (bez tonacji – kwinta). Formanty zostają (PSOLA).
export async function harmonize(buf: AudioBuffer, key: Key | null, degrees = 2): Promise<AudioBuffer> {
  const sr = buf.sampleRate, x = buf.getChannelData(0)
  const tr = await trackPitch(x, sr)
  const corr = new Float32Array(tr.f0.length)
  const sc = key ? SCALE[key.minor ? 'minor' : 'major'] : null
  let c = 0
  for (let k = 0; k < corr.length; k++) {
    const f = tr.f0[k]; if (!f) continue
    const m = 69 + 12 * Math.log2(f / 440)
    let target: number
    if (!sc) target = Math.round(m) + 7
    else {
      // najbliższy stopień skali, potem o `degrees` stopni wyżej
      // najbliższy dźwięk skali (bezwzględnie, z oktawą) i jego stopień
      let idx = 0, oct = 0, dist = 99
      const o0 = Math.floor((m - key!.root) / 12)
      for (let o = o0 - 1; o <= o0 + 1; o++) sc.forEach((s, i) => { const d = Math.abs(key!.root + s + 12 * o - m); if (d < dist) { dist = d; idx = i; oct = o } })
      const j = idx + degrees
      target = key!.root + sc[j % 7] + 12 * (oct + Math.floor(j / 7))
    }
    c += 0.3 * ((target - m) - c)
    corr[k] = Math.max(-12, Math.min(12, c))
  }
  const y = psola(x, sr, tr, corr)
  const out = new AudioBuffer({ numberOfChannels: 1, length: buf.length, sampleRate: sr })
  out.copyToChannel(y as Float32Array<ArrayBuffer>, 0)
  return out
}
