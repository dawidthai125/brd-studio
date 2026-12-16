// Odszumianie wokalu (RNNoise w WebAssembly) w osobnym wątku. Wejście: mono 48 kHz. Nic nie wychodzi z telefonu.
import { Rnnoise } from '@shiguredo/rnnoise-wasm'
import simdUrl from '@shiguredo/rnnoise-wasm/dist/rnnoise_simd.wasm?url'
import plainUrl from '@shiguredo/rnnoise-wasm/dist/rnnoise.wasm?url'
import { cleanVoice } from './denoise-core'

// Celowo wydanie 2022.2.0: nowsze (2025.x, większy model bez SIMD) liczyło się ok. 10 razy dłużej.
// Pliki wskazujemy sami, bo Vite zmienia ich nazwy. Bez SIMD (iOS przed 16.4) idzie zwykła wersja.
const SIMD = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]))
function loadModel(): Promise<Rnnoise> {
  const url = new URL(SIMD ? simdUrl : plainUrl, self.location.href).href, cut = url.lastIndexOf('/')
  return Rnnoise.load({ assetsPath: url.slice(0, cut), wasmFileName: url.slice(cut + 1) } as Parameters<typeof Rnnoise.load>[0])
}

const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t)
let ready: Promise<Rnnoise> | null = null

self.onmessage = async (e: MessageEvent<{ id: number; x: Float32Array }>) => {
  const { id, x } = e.data
  try {
    const rn = await (ready ??= loadModel())
    const out = cleanVoice(rn, x, (progress) => post({ id, progress }))
    post({ id, out }, [out.buffer])
  } catch (err) { ready = null; post({ id, error: String(err) }) }
}
