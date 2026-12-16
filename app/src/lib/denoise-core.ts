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
