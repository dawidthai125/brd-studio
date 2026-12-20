// Analiza poziomów bez DOM: przestery w nagraniu i startowy balans wokal/bit.

export const CLIP_LEVEL = 0.99

// Przester: próbki na granicy zakresu. Liczymy odcinki (≥ 2 próbki z rzędu), bo pojedyncza próbka 0,99 to zwykle szczyt, nie obcięcie.
export function clipStats(pcm: Float32Array): { runs: number; samples: number; ratio: number } {
  let runs = 0, samples = 0, len = 0
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]) >= CLIP_LEVEL) { len++; continue }
    if (len >= 2) { runs++; samples += len }
    len = 0
  }
  if (len >= 2) { runs++; samples += len }
  return { runs, samples, ratio: pcm.length ? samples / pcm.length : 0 }
}

// Wyraźny przester: kilka obciętych miejsc albo ≥ 0,01% próbek.
export const isClipped = (s: { runs: number; ratio: number }) => s.runs >= 3 || s.ratio >= 1e-4

// Nagranie bez głosu: mniej niż 3 fragmenty po 100 ms głośniejsze niż próg RMS. Pojedynczy trzask przy starcie mikrofonu
// nie liczy się jako dźwięk; składowa stała jest pomijana. Próg −60 dB = nic nie słychać (także cichy pokój bez śpiewu);
// próg −90 dB (DEAD) = mikrofon nie podał sygnału: odcięty przez system albo zajęty. Działający mikrofon zawsze trochę szumi.
export const QUIET = 1e-6, DEAD = 1e-9
export function isSilent(pcm: Float32Array, sr: number, power = QUIET): boolean {
  const n = Math.max(1, Math.round(sr * 0.1)), need = Math.max(1, Math.min(3, Math.floor(pcm.length / n)))
  let loud = 0
  for (let i = 0; i < pcm.length; i += n) {
    const e = Math.min(pcm.length, i + n)
    let s = 0, q = 0
    for (let j = i; j < e; j++) { s += pcm[j]; q += pcm[j] * pcm[j] }
    const m = s / (e - i)
    if (q / (e - i) - m * m > power && ++loud >= need) return false
  }
  return true
}

// Czy w bieżącym fragmencie (np. z analizatora) jest obcięcie.
export function hasClip(d: Float32Array): boolean {
  let len = 0
  for (const v of d) { if (Math.abs(v) >= CLIP_LEVEL) { if (++len >= 2) return true } else len = 0 }
  return false
}

// Głośność fragmentów z głosem (bramka jak w pomiarze LUFS: −70 dB bezwzględnie, −10 dB względem średniej), w dB RMS.
export function gatedDb(ch: Float32Array, sr: number, win = 0.1): number | null {
  const n = Math.max(1, Math.round(win * sr)), hop = Math.max(1, n >> 2)
  const pw: number[] = []
  for (let i = 0; i + n <= ch.length; i += hop) {
    let s = 0; for (let j = i; j < i + n; j++) s += ch[j] * ch[j]
    pw.push(s / n)
  }
  const abs = pw.filter((p) => p > 1e-7) // −70 dB
  if (!abs.length) return null
  const mean = abs.reduce((a, b) => a + b, 0) / abs.length
  const rel = abs.filter((p) => p >= mean / 10)
  const m = rel.reduce((a, b) => a + b, 0) / rel.length
  return 10 * Math.log10(m)
}

// Eksport do 16-bit WAV obcina wszystko powyżej 0 dBFS (twardy przester). Gdy szczyt miksu przekracza próg,
// ścisz cały miks równo (balans zostaje). Zwraca, o ile dB ściszono (0 = bez zmian). Zmienia tablice w miejscu.
export function fitPeak(chs: Float32Array[], ceiling = 0.98): number {
  let peak = 0
  for (const c of chs) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > peak) peak = a }
  if (peak <= ceiling) return 0
  const g = ceiling / peak
  for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= g
  return Math.round(-20 * Math.log10(g) * 10) / 10
}

export function mono(chs: Float32Array[]): Float32Array {
  if (chs.length === 1) return chs[0]
  const out = new Float32Array(chs[0].length)
  for (const c of chs) for (let i = 0; i < out.length; i++) out[i] += c[i] / chs.length
  return out
}

// Startowe wzmocnienie wokalu: wokal ~3 dB nad bitem (przy jego suwaku). Zakres suwaka 0,3–4.
export const VOCAL_OVER_BEAT_DB = 3
export const VOCAL_GAIN_MAX = 4 // +12 dB: zwykły wokal z telefonu (ok. −21 dB) mieści się bez dobijania do końca
// Wzmocnienie potrzebne bez ograniczenia suwaka (do wykrycia zbyt cichego nagrania).
export function neededVocalGain(vocal: Float32Array, beat: Float32Array, sr: number, beatGain: number, beatSr = sr): number | null {
  const v = gatedDb(vocal, sr), b = gatedDb(beat, beatSr)
  if (v == null || b == null) return null
  const target = b + 20 * Math.log10(Math.max(1e-3, beatGain)) + VOCAL_OVER_BEAT_DB
  return Math.pow(10, (target - v) / 20)
}
export function autoVocalGain(vocal: Float32Array, beat: Float32Array, sr: number, beatGain: number, beatSr = sr): number | null {
  const g = neededVocalGain(vocal, beat, sr, beatGain, beatSr)
  return g == null ? null : Math.round(Math.min(VOCAL_GAIN_MAX, Math.max(0.3, g)) * 100) / 100
}
// Nagranie tak ciche, że nawet maksymalny suwak zostawia wokal wyraźnie (> 3 dB) poniżej celu.
export const tooQuiet = (needed: number | null) => needed != null && needed > VOCAL_GAIN_MAX * 1.41
