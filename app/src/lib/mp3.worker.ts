// Kodowanie MP3 w osobnym wątku, żeby nie blokować ekranu.
import { Mp3Encoder } from '@breezystack/lamejs'

type Job = { id: number; channels: Float32Array[]; sampleRate: number; kbps: number }

const toInt16 = (f: Float32Array) => {
  const o = new Int16Array(f.length)
  for (let i = 0; i < f.length; i++) { const s = Math.max(-1, Math.min(1, f[i])); o[i] = s < 0 ? s * 0x8000 : s * 0x7fff }
  return o
}

self.onmessage = (e: MessageEvent<Job>) => {
  const { id, channels, sampleRate, kbps } = e.data
  try {
    const enc = new Mp3Encoder(channels.length, sampleRate, kbps)
    const L = toInt16(channels[0]), R = channels[1] ? toInt16(channels[1]) : undefined
    const parts: Uint8Array[] = [], BLOCK = 1152 * 20
    for (let i = 0; i < L.length; i += BLOCK) {
      const d = enc.encodeBuffer(L.subarray(i, i + BLOCK), R?.subarray(i, i + BLOCK))
      if (d.length) parts.push(d.slice())
      if ((i / BLOCK) % 50 === 0) (self as unknown as Worker).postMessage({ id, progress: i / L.length })
    }
    const end = enc.flush(); if (end.length) parts.push(end.slice())
    ;(self as unknown as Worker).postMessage({ id, parts })
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, error: String(err) })
  }
}
