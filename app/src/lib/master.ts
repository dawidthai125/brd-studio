// Mastering w aplikacji: barwa + kompresja „klej” + limiter z wyprzedzeniem,
// normalizacja do docelowej głośności (ITU-R BS.1770 / EBU R128) z kontrolą szczytów rzeczywistych.

import { adaptiveTone, clampTone, FIXED_TONE, NEUTRAL_TONE, gapSize, toneGap, toneProfile, type MasterTone } from './spectrum'

// toneGap: proporcje bas / 250 Hz / góra bitu (po tym samym kompresorze i limiterze) minus mastera (dB, 0 = barwa bitu).
export interface MasterResult { buffer: AudioBuffer; lufs: number; truePeak: number; gainDb: number; tone: MasterTone; toneGap: { low: number; mud: number; high: number } | null }
// reference: bit – barwa mastera dopasowywana do jego proporcji bas/środek/góra (bez bitu stałe półki).
export interface MasterOptions { targetLufs?: number; ceilingDbtp?: number; reference?: AudioBuffer | null }

const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-12))
const lin = (d: number) => Math.pow(10, d / 20)
const r1 = (x: number) => Math.round(x * 10) / 10 || 0

// ---------- pomiar głośności ----------
interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }
function kWeighting(sr: number): [Biquad, Biquad] {
  // Współczynniki filtrów K wyliczane dla dowolnej częstotliwości próbkowania (jak w pyloudnorm).
  let G = 3.99984385397, Q = 0.7071752369554193, fc = 1681.974450955533
  let K = Math.tan(Math.PI * fc / sr), Vh = lin(G), Vb = Math.pow(Vh, 0.4996667741545416)
  let a0 = 1 + K / Q + K * K
  const shelf = { b0: (Vh + Vb * K / Q + K * K) / a0, b1: 2 * (K * K - Vh) / a0, b2: (Vh - Vb * K / Q + K * K) / a0, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 }
  Q = 0.5003270373253953; fc = 38.13547087613982; G = 0
  K = Math.tan(Math.PI * fc / sr); a0 = 1 + K / Q + K * K
  const hp = { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 }
  return [shelf, hp]
}
function filter(x: Float32Array, f: Biquad): Float32Array {
  const y = new Float32Array(x.length)
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = f.b0 * x[i] + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v
  }
  return y
}

export function integratedLufs(chs: Float32Array[], sr: number): number {
  const [shelf, hp] = kWeighting(sr)
  const w = chs.map((c) => filter(filter(c, shelf), hp))
  const block = Math.round(0.4 * sr), hop = Math.round(0.1 * sr)
  const z: number[] = []
  for (let s = 0; s + block <= w[0].length; s += hop) {
    let sum = 0
    for (const c of w) { let a = 0; for (let i = s; i < s + block; i++) a += c[i] * c[i]; sum += a / block }
    z.push(sum)
  }
  if (!z.length) return -70
  const L = (v: number) => -0.691 + 10 * Math.log10(Math.max(v, 1e-12))
  const abs = z.filter((v) => L(v) > -70)
  if (!abs.length) return -70
  const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10
  const gated = abs.filter((v) => L(v) > rel)
  return L(gated.reduce((a, b) => a + b, 0) / gated.length)
}

// Szczyt rzeczywisty: nadpróbkowanie 4× filtrem interpolującym (okno Hanna, 48 współczynników).
const TP_TAPS = (() => {
  const n = 48, up = 4, h: number[][] = Array.from({ length: up }, () => [])
  for (let p = 0; p < up; p++) for (let k = 0; k < n / up; k++) {
    const i = k * up + p, t = (i - n / 2) / up
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)
    h[p].push(sinc * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n)))
  }
  return h
})()
export function truePeakDb(chs: Float32Array[]): number {
  let peak = 0
  for (const c of chs) {
    for (let i = 0; i < c.length; i++) {
      const a = Math.abs(c[i]); if (a > peak) peak = a
      if (a < peak * 0.5) continue // między próbkami niewiele ponad szczyt próbki – pomijamy ciche miejsca
      for (const taps of TP_TAPS) {
        let v = 0
        for (let k = 0; k < taps.length; k++) { const j = i - k + taps.length / 2; if (j >= 0 && j < c.length) v += taps[k] * c[j] }
        if (Math.abs(v) > peak) peak = Math.abs(v)
      }
    }
  }
  return db(peak)
}

// ---------- obróbka ----------
// DynamicsCompressorNode opóźnia dźwięk o 6 ms (wyprzedzenie): bez wyrównania master zaczynał się 6 ms po miksie
// i tracił ostatnie 6 ms (raport S23 18.12). Renderujemy o tyle dłużej i obcinamy początek.
const GLUE_LOOKAHEAD_S = 0.006
async function toneAndGlue(src: AudioBuffer, o: MasterTone): Promise<AudioBuffer> {
  const skip = Math.floor(GLUE_LOOKAHEAD_S * src.sampleRate)
  const c = new OfflineAudioContext(2, src.length + skip, src.sampleRate)
  const s = c.createBufferSource(); s.buffer = src
  const sub = c.createBiquadFilter(); sub.type = 'highpass'; sub.frequency.value = 28; sub.Q.value = 20 * Math.log10(Math.SQRT1_2) /* Q w dB: Butterworth bez rezonansu */
  const mud = c.createBiquadFilter(); mud.type = 'peaking'; mud.frequency.value = 300; mud.Q.value = 0.9; mud.gain.value = o.mud
  const low = c.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 120; low.gain.value = o.warmth
  const high = c.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 9000; high.gain.value = o.air
  const glue = c.createDynamicsCompressor()
  glue.threshold.value = -16; glue.ratio.value = 2; glue.knee.value = 8; glue.attack.value = 0.03; glue.release.value = 0.25
  const makeup = c.createGain(); makeup.gain.value = lin(2)
  s.connect(sub).connect(mud).connect(low).connect(high).connect(glue).connect(makeup).connect(c.destination)
  s.start()
  const r = await c.startRendering()
  const out = new AudioBuffer({ numberOfChannels: 2, length: src.length, sampleRate: src.sampleRate })
  for (let ch = 0; ch < 2; ch++) out.copyToChannel(r.getChannelData(ch).subarray(skip), ch)
  return out
}

// Obwiednia szczytu rzeczywistego wejścia: dla każdej próbki największa wartość z próbki i punktów międzypróbkowych
// (te same współczynniki co truePeakDb), wspólna dla kanałów. Liczona raz – wzmocnienie jest liniowe.
// Bez tego limiter pilnował tylko próbek, a szczyty międzypróbkowe (np. z bitu MP3) wymuszały obniżenie progu
// dla całego utworu nawet do −3 dBFS: przy −11 LUFS wzmocnienie dochodziło do +24 dB przy średnio 16 dB ściszania.
function truePeakEnvelope(chs: Float32Array[]): Float32Array {
  const n = chs[0].length, e = new Float32Array(n)
  for (const c of chs) {
    for (let i = 0; i < n; i++) {
      let p = Math.abs(c[i])
      for (let q = 1; q < TP_TAPS.length; q++) {
        const taps = TP_TAPS[q]; let v = 0
        for (let k = 0; k < taps.length; k++) { const j = i - k + taps.length / 2; if (j >= 0 && j < n) v += taps[k] * c[j] }
        if (Math.abs(v) > p) p = Math.abs(v)
      }
      // punkt międzypróbkowy leży między i a i+1 – liczy się dla obu
      if (p > e[i]) e[i] = p
      if (i + 1 < n && p > e[i + 1]) e[i + 1] = p
    }
  }
  return e
}

// Limiter z wyprzedzeniem 5 ms na obwiedni szczytu rzeczywistego: wspólne wzmocnienie dla kanałów, atak jako rampa 5 ms
// kończąca się na szczycie (skok wzmocnienia sam tworzy szczyty międzypróbkowe), płynne puszczanie.
function limit(chs: Float32Array[], tpEnv: Float32Array, sr: number, gain: number, ceiling: number): Float32Array[] {
  const n = chs[0].length, look = Math.round(0.005 * sr)
  const rel = Math.exp(-1 / (0.08 * sr))
  const need = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const p = tpEnv[i] * gain
    need[i] = p > ceiling ? ceiling / p : 1
  }
  // minimum w oknie wyprzedzenia (kolejka monotoniczna)
  const minAhead = new Float32Array(n), dq: number[] = []
  for (let i = n - 1; i >= 0; i--) {
    while (dq.length && need[dq[dq.length - 1]] >= need[i]) dq.pop()
    dq.push(i)
    while (dq[0] > i + look) dq.shift()
    minAhead[i] = need[dq[0]]
  }
  // obwiednia: natychmiastowe zejście do minimum z okna, płynne puszczanie
  const env = new Float32Array(n)
  let g = 1
  for (let i = 0; i < n; i++) {
    const t = minAhead[i]
    g = t < g ? t : t - (t - g) * rel
    env[i] = g
  }
  // średnia z ostatnich look+1 wartości: każda z nich widziała szczyt w swoim oknie, więc średnia na szczycie ≤ need
  const out = chs.map(() => new Float32Array(n)), L = look + 1
  let acc = 0
  for (let i = 0; i < n; i++) {
    acc += env[i]; if (i >= L) acc -= env[i - L]
    const gs = acc / Math.min(i + 1, L)
    for (let c = 0; c < chs.length; c++) out[c][i] = Math.max(-ceiling, Math.min(ceiling, chs[c][i] * gain * gs))
  }
  return out
}

// Dobór wzmocnienia przed limiterem metodą siecznych: limiter „zjada” część wzmocnienia,
// więc każdy przebieg uczy się, ile LUFS daje 1 dB wzmocnienia.
const tick = () => new Promise<void>((r) => setTimeout(r, 0)) // oddaj wątek, żeby napis postępu się odświeżył
export async function normalizeLoudness(chs: Float32Array[], sr: number, targetLufs: number, ceilingDbtp: number, onStep?: (t: string) => void) {
  const l0 = integratedLufs(chs, sr)
  const tpEnv = truePeakEnvelope(chs)
  let gainDb = Math.min(24, targetLufs - l0)
  let ceiling = lin(ceilingDbtp - 0.4)
  let prev: [number, number] | null = null
  let best: { out: Float32Array[]; lufs: number; tp: number; gainDb: number } | null = null
  for (let pass = 0; pass < 8; pass++) {
    onStep?.(`Limiter ${pass + 1}`); await tick()
    const out = limit(chs, tpEnv, sr, lin(gainDb), ceiling)
    const lufs = integratedLufs(out, sr)
    const tp = truePeakDb(out)
    const tpOk = tp <= ceilingDbtp
    if (tpOk && (!best || Math.abs(lufs - targetLufs) < Math.abs(best.lufs - targetLufs))) best = { out, lufs, tp, gainDb }
    if (tpOk && Math.abs(lufs - targetLufs) <= 0.3) break
    if (!tpOk) { ceiling *= lin(ceilingDbtp - tp - 0.1); continue }
    let slope = 1
    if (prev && Math.abs(gainDb - prev[0]) > 0.05) slope = Math.max(0.15, Math.min(1, (lufs - prev[1]) / (gainDb - prev[0])))
    prev = [gainDb, lufs]
    gainDb = Math.min(24, gainDb + Math.max(-8, Math.min(8, (targetLufs - lufs) / slope)))
  }
  if (!best) { const out = limit(chs, tpEnv, sr, lin(gainDb), ceiling * 0.8); best = { out, lufs: integratedLufs(out, sr), tp: truePeakDb(out), gainDb } }
  return best
}

export async function master(src: AudioBuffer, opts: MasterOptions = {}, onStep?: (t: string) => void): Promise<MasterResult> {
  const o = { targetLufs: -14, ceilingDbtp: -1, ...opts }
  onStep?.('Analiza barwy'); await tick()
  const tone = o.reference ? adaptiveTone(src, o.reference) : FIXED_TONE
  const pass = async (from: AudioBuffer, t: MasterTone) => {
    onStep?.('Barwa i kompresja'); await tick()
    const toned = await toneAndGlue(from, t)
    const r = await normalizeLoudness([toned.getChannelData(0), toned.getChannelData(1)], toned.sampleRate, o.targetLufs, o.ceilingDbtp, onStep)
    return { r, sr: toned.sampleRate, tone: t, prof: toneProfile(r.out, toned.sampleRate) }
  }
  // Wzorzec: bit przepuszczony przez ten sam kompresor i limiter do tej samej głośności (bez półek). Różnica mierzy wtedy
  // tylko wpływ wokalu – nie skutek głośności (Klub), którego EQ nie naprawi (test #33: półki na granicach, góra 3,6 dB od bitu).
  const ref = o.reference ? (await pass(o.reference, NEUTRAL_TONE)).prof : null
  const run = async (t: MasterTone) => { const p = await pass(src, t); return { ...p, gap: ref ? toneGap(p.prof, ref) : null } }
  // Pętla barwy: mierzymy proporcje gotowego mastera (po kompresorze i limiterze) i poprawiamy półki o różnicę do bitu.
  // Zostaje przebieg najbliższy bitowi.
  let best = await run(tone)
  for (let i = 0; i < 2 && best.gap && ref && gapSize(best.gap) > 1; i++) {
    const g = best.gap
    const t = clampTone({ warmth: best.tone.warmth + g.low * 0.9, air: best.tone.air + g.high * 0.9, mud: best.tone.mud + g.mud * 0.9 })
    if (t.warmth === best.tone.warmth && t.air === best.tone.air && t.mud === best.tone.mud) break
    const next = await run(t)
    if (gapSize(next.gap!) < gapSize(g)) best = next; else break
  }
  const r = best.r
  const buffer = new AudioBuffer({ numberOfChannels: 2, length: r.out[0].length, sampleRate: best.sr })
  r.out.forEach((c, i) => buffer.copyToChannel(c as Float32Array<ArrayBuffer>, i))
  return { buffer, lufs: Math.round(r.lufs * 10) / 10, truePeak: Math.round(r.tp * 10) / 10, gainDb: Math.round(r.gainDb * 10) / 10, tone: best.tone, toneGap: best.gap && { low: r1(best.gap.low), mud: r1(best.gap.mud), high: r1(best.gap.high) } }
}
