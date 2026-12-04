// BRD TUNE – strojenie wokalu do skali bitu, w całości na telefonie.
// 1) wysokość dźwięku: YIN na sygnale zdziesiątkowanym do ~12 kHz,
// 2) docelowa nuta: najbliższy stopień skali (z histerezą) i wygładzona korekta (szybkość strojenia),
// 3) przestrojenie: TD-PSOLA (ziarna dwóch okresów z oknem Hanna, normalizacja sumą okien).

export const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const NOTE_PL = ['C', 'Cis', 'D', 'Dis', 'E', 'F', 'Fis', 'G', 'Gis', 'A', 'B', 'H']
export interface Key { root: number; minor: boolean }
export type TuneSpeed = 'natural' | 'hard'

// „E minor”, „F#m”, „Bb major”, „a-moll”, „Cis-dur”…; samo „moll”/„dur” nie ma toniki → null
export function parseKey(s: string | null | undefined): Key | null {
  if (!s) return null
  const m = s.trim().match(/^([A-Ha-h])(#|b|is|es|s)?\s*-?\s*(.*)$/)
  if (!m) return null
  const base: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11, h: 11 }
  let root = base[m[1].toLowerCase()]
  // w notacji polskiej samo „B” to B (Bb), a „H” to H (B)
  if (m[1] === 'B' && /moll|dur/i.test(m[3]) && !m[2]) root = 10
  if (m[2] === '#' || m[2] === 'is') root += 1
  if (m[2] === 'b' || m[2] === 'es' || m[2] === 's') root -= 1
  const rest = m[3].toLowerCase()
  const minor = /^(m(?!aj)|min|moll)/.test(rest) || (rest === '' && m[1] === m[1].toLowerCase())
  return { root: (root + 12) % 12, minor }
}
export const keyName = (k: Key) => `${NOTE_PL[k.root]}-${k.minor ? 'moll' : 'dur'}`
export const keyId = (k: Key) => `${NOTES[k.root]} ${k.minor ? 'minor' : 'major'}`

function scaleSet(k: Key | null): boolean[] {
  if (!k) return Array(12).fill(true)
  const steps = k.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]
  const s = Array(12).fill(false); for (const x of steps) s[(k.root + x) % 12] = true
  return s
}

// ---------- wspólne ----------
function lowpass(x: Float32Array, sr: number, fc: number): Float32Array {
  const w = 2 * Math.PI * fc / sr, al = Math.sin(w) / (2 * 0.7071), cw = Math.cos(w), a0 = 1 + al
  const b0 = (1 - cw) / 2 / a0, b1 = (1 - cw) / a0, b2 = b0, a1 = -2 * cw / a0, a2 = (1 - al) / a0
  const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v }
  return y
}
function decimate(x: Float32Array, sr: number, target: number): [Float32Array, number] {
  const d = Math.max(1, Math.round(sr / target))
  if (d === 1) return [x, sr]
  const f = lowpass(lowpass(x, sr, 0.4 * sr / d), sr, 0.4 * sr / d)
  const y = new Float32Array(Math.floor(f.length / d)); for (let i = 0; i < y.length; i++) y[i] = f[i * d]
  return [y, sr / d]
}
export function toMono(chs: Float32Array[]): Float32Array {
  if (chs.length === 1) return chs[0]
  const y = new Float32Array(chs[0].length)
  for (const c of chs) for (let i = 0; i < y.length; i++) y[i] += c[i] / chs.length
  return y
}
const pause = () => new Promise((r) => setTimeout(r, 0))

// ---------- wysokość dźwięku (YIN) ----------
export interface PitchTrack { f0: Float32Array; hop: number; sr: number } // f0 = 0 → bez tonu; hop w próbkach pełnej częstotliwości
export async function trackPitch(x: Float32Array, sr: number, fmin = 65, fmax = 1000): Promise<PitchTrack> {
  const [y, fs] = decimate(x, sr, 12000)
  const W = Math.round(0.03 * fs), tMin = Math.floor(fs / fmax), tMax = Math.ceil(fs / fmin), hop = Math.round(0.01 * fs)
  const frames = Math.max(0, Math.floor((y.length - W - tMax) / hop) + 1)
  const f0 = new Float32Array(frames)
  const d = new Float32Array(tMax + 2)
  let peak = 0; for (let i = 0; i < y.length; i++) peak = Math.max(peak, Math.abs(y[i]))
  const gate = peak * 0.03 // ~ -30 dB od szczytu: poniżej traktujemy jako ciszę
  for (let k = 0; k < frames; k++) {
    if (k % 400 === 399) await pause()
    const s = k * hop
    let e = 0; for (let j = 0; j < W; j++) e += y[s + j] * y[s + j]
    if (Math.sqrt(e / W) < gate) continue
    d[0] = 1; let run = 0, best = -1
    for (let t = 1; t <= tMax; t++) {
      let acc = 0
      for (let j = 0; j < W; j++) { const v = y[s + j] - y[s + j + t]; acc += v * v }
      run += acc; d[t] = run > 0 ? acc * t / run : 1
    }
    for (let t = tMin; t < tMax; t++) {
      if (d[t] < 0.15) { while (t + 1 < tMax && d[t + 1] < d[t]) t++; best = t; break }
    }
    if (best < 0) continue
    const a = d[best - 1], b = d[best], c = d[best + 1]
    const shift = (a - 2 * b + c) !== 0 ? (a - c) / (2 * (a - 2 * b + c)) : 0
    f0[k] = fs / (best + Math.max(-1, Math.min(1, shift)))
  }
  // mediana z 5 ramek i usunięcie krótkich wysepek tonu (<40 ms)
  const med = new Float32Array(frames)
  for (let k = 0; k < frames; k++) {
    if (!f0[k]) continue
    const w: number[] = []; for (let j = k - 2; j <= k + 2; j++) if (j >= 0 && j < frames && f0[j]) w.push(f0[j])
    w.sort((p, q) => p - q); med[k] = w[w.length >> 1]
  }
  for (let k = 0; k < frames;) {
    if (!med[k]) { k++; continue }
    let e = k; while (e < frames && med[e]) e++
    if (e - k < 4) med.fill(0, k, e)
    k = e
  }
  const scale = sr / fs
  return { f0: med, hop: hop * scale, sr }
}

// ---------- docelowa wysokość ----------
const midi = (f: number) => 69 + 12 * Math.log2(f / 440)
export function correction(track: PitchTrack, key: Key | null, speed: TuneSpeed): Float32Array {
  const allowed = scaleSet(key)
  const tau = speed === 'hard' ? 0.004 : 0.07 // s
  const alpha = 1 - Math.exp(-(track.hop / track.sr) / tau)
  const out = new Float32Array(track.f0.length)
  let target = -1, c = 0
  for (let k = 0; k < out.length; k++) {
    const f = track.f0[k]
    if (!f) { target = -1; continue }
    const m = midi(f)
    let best = Math.round(m), dist = 99
    for (let n = Math.floor(m) - 2; n <= Math.ceil(m) + 2; n++) if (allowed[((n % 12) + 12) % 12] && Math.abs(n - m) < dist) { dist = Math.abs(n - m); best = n }
    // histereza: zmiana nuty dopiero, gdy nowa jest wyraźnie bliżej (wibrato nie przeskakuje między nutami)
    if (target < 0) { target = best; c = target - m } else if (best !== target && dist + 0.45 < Math.abs(m - target)) target = best
    c += alpha * ((target - m) - c)
    out[k] = Math.max(-2, Math.min(2, c))
  }
  return out
}

// ---------- TD-PSOLA ----------
export function psola(x: Float32Array, sr: number, track: PitchTrack, corr: Float32Array): Float32Array {
  const n = x.length, P0 = Math.round(0.005 * sr)
  const at = (arr: Float32Array, i: number) => { const k = Math.min(arr.length - 1, Math.max(0, Math.round(i / track.hop))); return arr[k] }
  const period = (i: number) => { const f = at(track.f0, i); return f ? Math.round(sr / f) : P0 }
  const voiced = (i: number) => at(track.f0, i) > 0
  // znaczniki analizy: co okres, w dźwięcznych dociągnięte do lokalnego maksimum
  const marks: number[] = [], per: number[] = []
  for (let m = 0; m < n;) {
    const P = period(m)
    let pos = m
    if (voiced(m) && marks.length && voiced(marks[marks.length - 1])) {
      const r = Math.round(P / 5); let bv = -Infinity
      for (let j = Math.max(0, m - r); j <= Math.min(n - 1, m + r); j++) if (x[j] > bv) { bv = x[j]; pos = j }
      if (pos <= marks[marks.length - 1]) pos = m
    }
    marks.push(pos); per.push(P); m = pos + P
  }
  const y = new Float32Array(n), ws = new Float32Array(n)
  const hann = new Map<number, Float32Array>()
  const win = (P: number) => { let w = hann.get(P); if (!w) { w = new Float32Array(2 * P + 1); for (let i = 0; i <= 2 * P; i++) w[i] = 0.5 - 0.5 * Math.cos(Math.PI * i / P); hann.set(P, w) } return w }
  let j = 0
  for (let t = 0; t < n;) {
    while (j + 1 < marks.length && Math.abs(marks[j + 1] - t) <= Math.abs(marks[j] - t)) j++
    const P = per[j], src = marks[j], w = win(P), dst = Math.round(t)
    for (let i = -P; i <= P; i++) {
      const a = src + i, b = dst + i
      if (a < 0 || a >= n || b < 0 || b >= n) continue
      y[b] += x[a] * w[i + P]; ws[b] += w[i + P]
    }
    // krok syntezy = lokalny odstęp znaczników / współczynnik; poza tonem wracamy dokładnie na znaczniki analizy
    const step = j + 1 < marks.length ? marks[j + 1] - marks[j] : P
    if (voiced(t)) t += Math.max(8, step / Math.pow(2, at(corr, t) / 12))
    else t = j + 1 < marks.length ? Math.max(t + 8, marks[j + 1]) : t + P
  }
  for (let i = 0; i < n; i++) y[i] = ws[i] > 0.2 ? y[i] / ws[i] : x[i]
  return y
}

// Pełne strojenie bufora wokalu. Zwraca nowy bufor (mono → oba kanały).
export async function brdTune(buf: AudioBuffer, key: Key | null, speed: TuneSpeed): Promise<AudioBuffer> {
  const chs = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i))
  const x = toMono(chs)
  const track = await trackPitch(x, buf.sampleRate)
  await pause()
  const y = psola(x, buf.sampleRate, track, correction(track, key, speed))
  const out = new AudioBuffer({ numberOfChannels: buf.numberOfChannels, length: buf.length, sampleRate: buf.sampleRate })
  for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(y as Float32Array<ArrayBuffer>, c)
  return out
}

// ---------- tonacja bitu (dla bitów bez opisu tonacji) ----------
function fftMag(re: Float32Array): Float32Array {
  const n = re.length, im = new Float32Array(n)
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr
      }
    }
  }
  const m = new Float32Array(n / 2); for (let i = 0; i < n / 2; i++) m[i] = Math.hypot(re[i], im[i])
  return m
}
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
// Zwraca tonację i pewność (różnica korelacji między 1. a 2. kandydatem); mała pewność = lepiej stroić chromatycznie.
export async function estimateKey(buf: AudioBuffer): Promise<{ key: Key; margin: number }> {
  const x = toMono(Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i)))
  const [y, fs] = decimate(x, buf.sampleRate, 11025)
  const N = 4096, chroma = new Float64Array(12)
  for (let s = 0, k = 0; s + N <= y.length; s += N, k++) {
    if (k % 50 === 49) await pause()
    const fr = new Float32Array(N); for (let i = 0; i < N; i++) fr[i] = y[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N))
    const mag = fftMag(fr)
    for (let b = 1; b < mag.length; b++) {
      const f = b * fs / N; if (f < 55 || f > 1760) continue
      const pc = ((Math.round(midi(f)) % 12) + 12) % 12
      chroma[pc] += mag[b] * mag[b]
    }
  }
  const corr = (p: number[], r: number) => {
    const mx = chroma.reduce((a, b) => a + b) / 12, mp = p.reduce((a, b) => a + b) / 12
    let num = 0, dx = 0, dp = 0
    for (let i = 0; i < 12; i++) { const a = chroma[(i + r) % 12] - mx, b = p[i] - mp; num += a * b; dx += a * a; dp += b * b }
    return num / Math.sqrt(dx * dp || 1)
  }
  const all: [number, Key][] = []
  for (let r = 0; r < 12; r++) for (const minor of [false, true]) all.push([corr(minor ? KK_MIN : KK_MAJ, r), { root: r, minor }])
  all.sort((a, b) => b[0] - a[0])
  return { key: all[0][1], margin: all[0][0] - all[1][0] }
}
