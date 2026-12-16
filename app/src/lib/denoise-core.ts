import type { Rnnoise } from '@shiguredo/rnnoise-wasm'

// Model oddaje dźwięk spóźniony o 480 próbek (zmierzone na dwóch głosach) – przesuwamy go z powrotem, żeby wokal trafiał w bit.
export const DENOISE_DELAY = 480
export function cleanVoice(rn: Rnnoise, x: Float32Array, prog?: (p: number) => void): Float32Array<ArrayBuffer> {
  const st = rn.createDenoiseState(), F = rn.frameSize
  const out = new Float32Array(x.length), f = new Float32Array(F)
  let silent = 99 // ile ramek cyfrowej ciszy z rzędu (przerwy między dogrywkami): po czterech nie ma czego liczyć
  try {
    for (let i = 0, n = 0; i < x.length + DENOISE_DELAY; i += F, n++) {
      let loud = false
      for (let j = 0; j < F; j++) { const v = x[i + j] ?? 0; if (v) loud = true; f[j] = v * 32768 }
      silent = loud ? 0 : silent + 1
      if (silent < 4) {
        st.processFrame(f)
        for (let j = 0; j < F; j++) { const k = i + j - DENOISE_DELAY; if (k >= 0 && k < out.length) out[k] = f[j] / 32768 }
      }
      if (n % 500 === 0) prog?.(i / x.length)
    }
  } finally { st.destroy() }
  return out
}

// Model gasi też ciche końcówki słów, gdy giną w szumie. Tuż przed głosem i po nim zostaje więc więcej oryginału,
// a pełne czyszczenie wraca płynnie w pauzie. Szum zasłania tam przed chwilą śpiewane słowo.
export const EDGE_AMOUNT = 0.7
const PRE = 8, HOLD = 15, FADE = 15 // ramki po 10 ms
export function mixCleaned(dry: Float32Array, wet: Float32Array, amount: number, sampleRate: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(dry.length), F = Math.round(sampleRate / 100), n = Math.ceil(dry.length / F)
  const level = new Float32Array(n)
  for (let k = 0; k < n; k++) {
    let e = 0
    for (let i = k * F, end = Math.min(i + F, dry.length); i < end; i++) e += (wet[i] ?? 0) ** 2
    level[k] = e / F
  }
  // poziom głosu: 95. centyl głośnych ramek, żeby jedno puknięcie w mikrofon go nie zawyżyło
  const heard = level.filter((e) => e > 1e-8).sort()
  const gate = heard.length ? heard[Math.floor(heard.length * 0.95)] * 10 ** -3.5 : Infinity
  // edge: 1 = przy głosie, 0 = w pauzie
  const edge = new Float32Array(n + 1)
  for (let k = 0, since = Infinity; k < n; k++) {
    since = level[k] > gate ? 0 : since + 1
    edge[k] = since <= HOLD ? 1 : Math.max(0, 1 - (since - HOLD) / FADE)
  }
  for (let k = n - 1, until = Infinity; k >= 0; k--) {
    until = level[k] > gate ? 0 : until + 1
    edge[k] = Math.max(edge[k], until <= PRE ? 1 : Math.max(0, 1 - (until - PRE) / PRE))
  }
  edge[n] = edge[n - 1] ?? 0
  const drop = Math.max(0, amount - EDGE_AMOUNT)
  for (let i = 0; i < out.length; i++) {
    const k = Math.floor(i / F), t = (i - k * F) / F
    const a = amount - drop * (edge[k] + (edge[k + 1] - edge[k]) * t)
    out[i] = dry[i] * (1 - a) + (wet[i] ?? 0) * a
  }
  return out
}
