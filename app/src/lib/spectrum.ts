// Prosta analiza widma w pasmach oktawowych: do dopasowania EQ wokalu i barwy mastera do nagrania.

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x))
const r1 = (x: number) => Math.round(x * 10) / 10 || 0

// Średnia energia (dB) w paśmie oktawowym wokół f: filtr pasmowy RBJ (0 dB w środku pasma), szerokość 1 oktawy.
function bandDb(x: Float32Array, sr: number, f: number): number {
  const w0 = (2 * Math.PI * f) / sr, sn = Math.sin(w0), cs = Math.cos(w0)
  const alpha = sn * Math.sinh((Math.LN2 / 2) * 1 * (w0 / sn))
  const a0 = 1 + alpha, b0 = alpha / a0, b2 = -alpha / a0, a1 = (-2 * cs) / a0, a2 = (1 - alpha) / a0
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, e = 0
  for (let i = 0; i < x.length; i++) {
    const y = b0 * x[i] + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y; e += y * y
  }
  return 10 * Math.log10(Math.max(e / Math.max(1, x.length), 1e-20))
}
// Suma energii kilku pasm (dB); pasma powyżej 0,45·fs pomijane.
function bandsDb(x: Float32Array, sr: number, fs: number[]): number {
  const ok = fs.filter((f) => f < sr * 0.45)
  if (!ok.length) return -200
  return 10 * Math.log10(ok.reduce((s, f) => s + Math.pow(10, bandDb(x, sr, f) / 10), 0))
}

export function monoOf(b: AudioBuffer): Float32Array {
  if (b.numberOfChannels === 1) return b.getChannelData(0)
  const l = b.getChannelData(0), r = b.getChannelData(1), m = new Float32Array(l.length)
  for (let i = 0; i < l.length; i++) m[i] = (l[i] + r[i]) * 0.5
  return m
}

// ---------- wokal ----------
// Poziomy pasm względem środka (suma pasm 500 Hz, 1 kHz, 2 kHz) dla typowego wokalu – szacunek.
// Odnośnik szeroki, bo pojedyncze pasmo 1 kHz bywa dziurą: mikrofon Samsunga S23 Ultra ma ok. −10 dB przy 0,8–1,25 kHz
// i szczyt przy 4 kHz (prawdziwe nagrania, raport #15) – przy odnośniku 1 kHz każdy głos dostawał max cięcia i 0 obecności.
export const VOCAL_REF = { mud: -1, presence: -14 }
export interface VocalEq { mudDb: number; presenceDb: number }
const vocalCache = new WeakMap<AudioBuffer, VocalEq>()

// „Buczenie” (pasmo 250 Hz) tniemy tylko, gdy jest go więcej niż w typowym wokalu (do −4 dB).
// Obecność (3,5 kHz): typowy głos dostaje +3 dB, głos matowy więcej (do +5), jasny mniej (do 0).
export function vocalEq(v: AudioBuffer): VocalEq {
  const hit = vocalCache.get(v); if (hit) return hit
  const x = v.getChannelData(0), sr = v.sampleRate
  const ref = bandsDb(x, sr, [500, 1000, 2000])
  let eq: VocalEq = { mudDb: 0, presenceDb: 3 }
  if (ref > -90) {
    const mud = bandDb(x, sr, 250) - ref
    const pres = bandDb(x, sr, 3500) - ref
    eq = { mudDb: r1(-clamp(mud - VOCAL_REF.mud, 0, 4)), presenceDb: r1(clamp(3 + (VOCAL_REF.presence - pres), 0, 5)) }
  }
  vocalCache.set(v, eq); return eq
}

// ---------- master ----------
// Barwa mastera względem bitu: bit jest gotową, zmiksowaną produkcją, więc jego proporcje bas/środek/góra są celem.
export interface MasterTone { warmth: number; air: number; mud: number }
export const FIXED_TONE: MasterTone = { warmth: 1, air: 1.5, mud: -1.5 }
export interface ToneProfile { low: number; mud: number; high: number; mid: number }
export function toneProfile(chs: Float32Array[], sr: number): ToneProfile {
  let x = chs[0]
  if (chs.length > 1) { x = new Float32Array(chs[0].length); for (let i = 0; i < x.length; i++) x[i] = (chs[0][i] + chs[1][i]) * 0.5 }
  const mid = bandsDb(x, sr, [500, 1000, 2000])
  return { low: bandsDb(x, sr, [63, 125]) - mid, mud: bandDb(x, sr, 250) - mid, high: bandsDb(x, sr, [8000, 12500]) - mid, mid }
}
const chsOf = (b: AudioBuffer) => Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, i) => b.getChannelData(i))
export const profileOf = (b: AudioBuffer) => toneProfile(chsOf(b), b.sampleRate)
// Różnica proporcji (dB): dodatnia = w sygnale brakuje danego pasma względem wzorca.
export function toneGap(sig: ToneProfile, ref: ToneProfile) { return { low: ref.low - sig.low, mud: ref.mud - sig.mud, high: ref.high - sig.high } }
export const gapSize = (g: { low: number; mud: number; high: number }) => Math.abs(g.low) + Math.abs(g.mud) + Math.abs(g.high)
export const TONE_LIMITS = { warmth: [-3, 4], air: [-3, 4], mud: [-4, 1] } as const
export function clampTone(t: MasterTone): MasterTone {
  return { warmth: r1(clamp(t.warmth, ...TONE_LIMITS.warmth)), air: r1(clamp(t.air, ...TONE_LIMITS.air)), mud: r1(clamp(t.mud, ...TONE_LIMITS.mud)) }
}
export const NEUTRAL_TONE: MasterTone = { warmth: 0, air: 0, mud: 0 }
// Pierwsze przybliżenie (przed dynamiką): połowa różnicy miks–bit. Właściwą korektę robi pętla w master.ts,
// mierząc proporcje już po kompresorze i limiterze (pomiar #30: dynamika przesuwa je o 1–3 dB, różnie dla bitów).
export function adaptiveTone(mix: AudioBuffer, beat: AudioBuffer): MasterTone {
  const m = profileOf(mix), r = profileOf(beat)
  if (m.mid < -90 || r.mid < -90) return FIXED_TONE
  const g = toneGap(m, r)
  return clampTone({ warmth: g.low * 0.5, air: g.high * 0.5, mud: Math.min(0, g.mud * 0.5) })
}
