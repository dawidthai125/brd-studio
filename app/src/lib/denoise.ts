// „Odszum wokal”: szum tła, wentylator, komputer. Liczone w telefonie, bez wysyłania nagrania.
// `amount` = ile oczyszczonego sygnału: przy 1 zostaje tylko to, co model uznał za głos, niżej wraca trochę oryginału.
const SR = 48000
let worker: Worker | null = null
let seq = 0
const waiting = new Map<number, { res: (x: Float32Array) => void; rej: (e: Error) => void; prog?: (p: number) => void }>()
function getWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./denoise.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (e: MessageEvent<{ id: number; out?: Float32Array; progress?: number; error?: string }>) => {
    const w = waiting.get(e.data.id); if (!w) return
    if (e.data.progress != null) { w.prog?.(e.data.progress); return }
    waiting.delete(e.data.id)
    if (e.data.error) w.rej(new Error(e.data.error)); else w.res(e.data.out!)
  }
  worker.onerror = (e) => { waiting.forEach((w) => w.rej(new Error(e.message || 'denoise_worker'))); waiting.clear(); worker = null }
  return worker
}

async function resample(buf: AudioBuffer, sr: number, length: number): Promise<Float32Array> {
  if (buf.sampleRate === sr) return buf.getChannelData(0)
  const c = new OfflineAudioContext(1, length, sr)
  const s = c.createBufferSource(); s.buffer = buf; s.connect(c.destination); s.start(0)
  return (await c.startRendering()).getChannelData(0)
}

// Wynik modelu pamiętany przy nagraniu: zmiana siły tylko miesza go z oryginałem.
const cleaned = new WeakMap<AudioBuffer, Promise<Float32Array>>()
export async function denoise(buf: AudioBuffer, amount: number, prog?: (p: number) => void): Promise<AudioBuffer> {
  let job = cleaned.get(buf)
  if (!job) {
    job = (async () => {
      const x = (await resample(buf, SR, Math.ceil(buf.duration * SR))).slice()
      const id = ++seq
      const y = await new Promise<Float32Array>((res, rej) => { waiting.set(id, { res, rej, prog }); getWorker().postMessage({ id, x }, [x.buffer]) })
      if (buf.sampleRate === SR) return y
      const b = new AudioBuffer({ numberOfChannels: 1, length: y.length, sampleRate: SR })
      b.copyToChannel(y as Float32Array<ArrayBuffer>, 0)
      return resample(b, buf.sampleRate, buf.length)
    })()
    cleaned.set(buf, job); job.catch(() => cleaned.delete(buf))
  }
  const wet = await job, dry = buf.getChannelData(0), out = new Float32Array(buf.length)
  for (let i = 0; i < out.length; i++) out[i] = dry[i] * (1 - amount) + (wet[i] ?? 0) * amount
  const r = new AudioBuffer({ numberOfChannels: 1, length: buf.length, sampleRate: buf.sampleRate })
  r.copyToChannel(out, 0)
  return r
}
