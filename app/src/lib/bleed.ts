// Usuwanie bitu, który przeniknął z głośnika do mikrofonu (nagrywanie bez słuchawek).
// Znamy dokładnie odtwarzany bit, więc po nagraniu szukamy jego opóźnienia (GCC-PHAT)
// i odejmujemy go filtrem adaptacyjnym (blokowy filtr w dziedzinie częstotliwości, ~85 ms pogłosu).
// Czyste funkcje na Float32Array – działa w przeglądarce i w Node (testy).

// ---------- FFT (radix-2, w miejscu) ----------
const twiddles = new Map<number, { cos: Float64Array; sin: Float64Array; rev: Uint32Array }>()
function plan(n: number) {
  let p = twiddles.get(n)
  if (p) return p
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2)
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n) }
  const rev = new Uint32Array(n), bits = Math.log2(n)
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r }
  p = { cos, sin, rev }; twiddles.set(n, p); return p
}
function fft(re: Float64Array, im: Float64Array, inverse = false) {
  const n = re.length, { cos, sin, rev } = plan(n)
  for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t } }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const c = cos[k], s = inverse ? -sin[k] : sin[k]
        const a = i + j, b = a + half
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n }
}

// ---------- opóźnienie bitu w nagraniu ----------
// Zwraca opóźnienie (w próbkach) i siłę szczytu korelacji (0..1, >~0,08 = bit wyraźnie słychać w mikrofonie).
export function findDelay(mic: Float32Array, ref: Float32Array, sr: number, maxLagS = 0.6): { lag: number; strength: number } {
  const len = Math.min(mic.length, ref.length, 1 << 19)
  let n = 1; while (n < 2 * len) n <<= 1
  const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n)
  for (let i = 0; i < len; i++) { ar[i] = mic[i]; br[i] = ref[i] }
  fft(ar, ai); fft(br, bi)
  for (let i = 0; i < n; i++) { // mic * conj(ref), ważenie PHAT
    const r = ar[i] * br[i] + ai[i] * bi[i], im = ai[i] * br[i] - ar[i] * bi[i]
    const m = Math.hypot(r, im) + 1e-12
    ar[i] = r / m; ai[i] = im / m
  }
  fft(ar, ai, true)
  const maxLag = Math.min(n - 1, Math.round(maxLagS * sr))
  let lag = 0, best = -Infinity
  for (let i = 0; i <= maxLag; i++) if (ar[i] > best) { best = ar[i]; lag = i }
  return { lag, strength: best }
}

// ---------- odjęcie bitu (estymacja całego nagrania naraz) ----------
// Nagranie jest gotowe, więc transfer głośnik→pokój→mikrofon liczymy z całości (średnia widm wzajemnych):
// wokal nie jest skorelowany z bitem, więc uśrednia się do zera. Potem dokładny splot i odjęcie.
export interface BleedResult { out: Float32Array; lag: number; strength: number; removedDb: number; applied: boolean }

export function removeBleed(mic: Float32Array, beat: Float32Array, sr: number, opts: { irS?: number } = {}): BleedResult {
  const { lag, strength } = findDelay(mic, beat, sr)
  if (strength < 0.04) return { out: mic, lag, strength, removedDb: 0, applied: false }
  const pre = Math.min(lag, 256)
  const shift = lag - pre
  const ref = new Float32Array(mic.length)
  for (let i = 0; i < mic.length; i++) { const j = i - shift; ref[i] = j >= 0 && j < beat.length ? beat[j] : 0 }

  // drugi sygnał odniesienia: przester głośnika (składowa nieparzysta x³, znormalizowana)
  let pk = 1e-9; for (let i = 0; i < ref.length; i++) pk = Math.max(pk, Math.abs(ref[i]))
  const ref3 = new Float32Array(ref.length); for (let i = 0; i < ref.length; i++) { const v = ref[i] / pk; ref3[i] = v * v * v * pk }
  const refs = [ref, ref3]
  // 1) transfer H(f) z ramek ~340 ms (Hann, zakładka 75%), wspólnie dla obu odniesień (2×2 na prążek)
  const N = 1 << Math.ceil(Math.log2(0.34 * sr)), hop = N / 4
  const win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)
  const z = () => new Float64Array(N)
  const a11 = z(), a22 = z(), a12r = z(), a12i = z(), b1r = z(), b1i = z(), b2r = z(), b2i = z()
  const ur = z(), ui = z(), vr = z(), vi = z(), dr = z(), di = z()
  const estEnd = Math.min(mic.length, Math.round(90 * sr)) // do oszacowania wystarczy 90 s
  for (let st = 0; st + N <= estEnd; st += hop) {
    for (let i = 0; i < N; i++) { ur[i] = ref[st + i] * win[i]; vr[i] = ref3[st + i] * win[i]; dr[i] = mic[st + i] * win[i] } ui.fill(0); vi.fill(0); di.fill(0)
    fft(ur, ui); fft(vr, vi); fft(dr, di)
    for (let f = 0; f < N; f++) {
      a11[f] += ur[f] * ur[f] + ui[f] * ui[f]; a22[f] += vr[f] * vr[f] + vi[f] * vi[f]
      a12r[f] += ur[f] * vr[f] + ui[f] * vi[f]; a12i[f] += ur[f] * vi[f] - ui[f] * vr[f] // conj(U)·V
      b1r[f] += ur[f] * dr[f] + ui[f] * di[f]; b1i[f] += ur[f] * di[f] - ui[f] * dr[f]   // conj(U)·D
      b2r[f] += vr[f] * dr[f] + vi[f] * di[f]; b2i[f] += vr[f] * di[f] - vi[f] * dr[f]   // conj(V)·D
    }
  }
  let m1 = 0, m2 = 0; for (let f = 0; f < N; f++) { m1 += a11[f]; m2 += a22[f] } m1 /= N; m2 /= N
  if (!(m1 > 0)) return { out: mic, lag, strength, removedDb: 0, applied: false }
  const h1r = z(), h1i = z(), h2r = z(), h2i = z()
  for (let f = 0; f < N; f++) {
    // [a11 a12; conj(a12) a22] [H1; H2] = [b1; b2]
    const p = a11[f] + 1e-3 * m1, q = a22[f] + 1e-3 * m2
    const det = p * q - (a12r[f] * a12r[f] + a12i[f] * a12i[f])
    // H1 = (q·b1 − a12·b2)/det ; H2 = (p·b2 − conj(a12)·b1)/det
    h1r[f] = (q * b1r[f] - (a12r[f] * b2r[f] - a12i[f] * b2i[f])) / det
    h1i[f] = (q * b1i[f] - (a12r[f] * b2i[f] + a12i[f] * b2r[f])) / det
    h2r[f] = (p * b2r[f] - (a12r[f] * b1r[f] + a12i[f] * b1i[f])) / det
    h2i[f] = (p * b2i[f] - (a12r[f] * b1i[f] - a12i[f] * b1r[f])) / det
  }
  fft(h1r, h1i, true); fft(h2r, h2i, true)
  // 2) odpowiedzi impulsowe: przyczynowe, długość pogłosu irS (domyślnie 120 ms), łagodne wygaszenie
  const M = Math.min(N / 2, pre + Math.round((opts.irS ?? 0.12) * sr)), fade = Math.round(M / 8)
  const taper = (i: number) => (i > M - fade ? 0.5 + 0.5 * Math.cos((Math.PI * (i - (M - fade))) / fade) : 1)
  // 3) splot odniesień z h (overlap-add) i odjęcie
  const L = 1 << 15, F = 1 << Math.ceil(Math.log2(L + M))
  const echo = new Float64Array(mic.length + F)
  const br = new Float64Array(F), bi = new Float64Array(F)
  for (const [k, hr] of [h1r, h2r].entries()) {
    const Hr = new Float64Array(F), Hi = new Float64Array(F); for (let i = 0; i < M; i++) Hr[i] = hr[i] * taper(i); fft(Hr, Hi)
    const x = refs[k]
    for (let st = 0; st < mic.length; st += L) {
      br.fill(0); bi.fill(0); for (let i = 0; i < L && st + i < mic.length; i++) br[i] = x[st + i]
      fft(br, bi)
      for (let f = 0; f < F; f++) { const r = br[f] * Hr[f] - bi[f] * Hi[f], im = br[f] * Hi[f] + bi[f] * Hr[f]; br[f] = r; bi[f] = im }
      fft(br, bi, true)
      for (let i = 0; i < F; i++) echo[st + i] += br[i]
    }
  }
  const out = new Float32Array(mic.length); let eIn = 0, eOut = 0
  for (let i = 0; i < mic.length; i++) { const e = mic[i] - echo[i]; out[i] = e; eIn += mic[i] * mic[i]; eOut += e * e }
  const removedDb = eOut > 0 ? 10 * Math.log10(eIn / eOut) : 0
  if (!(removedDb > 0.5)) return { out: mic, lag, strength, removedDb: 0, applied: false }
  return { out, lag, strength, removedDb, applied: true }
}
