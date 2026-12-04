// Zamówienie bitu: walidacja, zadanie + pobranie monety (jedna transakcja), wysłanie do workera GPU.
import { admin, handler, json, userFrom } from '../_shared/common.ts'
import { caption, jobToken, validate } from '../_shared/beat.ts'

const ERR: Record<string, [number, string]> = {
  insufficient_coins: [402, 'Za mało BRD Coins'],
  subscription_required: [403, 'Generowanie wymaga aktywnej subskrypcji'],
  too_many_jobs: [429, 'Poczekaj, aż skończą się 2 generowane bity'],
  project_not_found: [404, 'Nie ma takiego projektu'],
}

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const user = await userFrom(req)
  if (!user) return json({ error: 'unauthorized', message: 'Zaloguj się ponownie' }, 401)
  const input = validate(await req.json().catch(() => ({})))
  if (typeof input === 'string') return json({ error: 'invalid', field: input, message: 'Nieprawidłowe ustawienia bitu' }, 400)

  const { caption: text, key } = caption(input)
  const db = admin()
  const { data: jobId, error } = await db.rpc('start_beat_job', { p_owner: user.id, p_params: { ...input, key, caption: text } })
  if (error) {
    const code = Object.keys(ERR).find((k) => error.message.includes(k))
    if (code) return json({ error: code, message: ERR[code][1] }, ERR[code][0])
    throw error
  }

  const path = `${user.id}/beat/${jobId}.mp3`
  const up = await db.storage.from('audio').createSignedUploadUrl(path)
  if (up.error) { await db.rpc('finish_job', { p_job: jobId, p_ok: false, p_asset: null, p_error: 'upload_url' }); throw up.error }

  const workerInput = {
    job_id: jobId, caption: text, bpm: input.bpm, key, duration: input.seconds, candidates: 2,
    upload_url: up.data.signedUrl, callback_url: `${Deno.env.get('SUPABASE_URL')}/functions/v1/beat-callback`, token: await jobToken(jobId),
  }
  const endpoint = Deno.env.get('RUNPOD_ENDPOINT_ID'), apiKey = Deno.env.get('RUNPOD_API_KEY')
  if (!endpoint || !apiKey) {
    // Test workera bez stałego endpointu: tylko konta z flagą app_metadata.brd_tester (ustawia ją wyłącznie
    // serwer/baza, użytkownik nie może jej zmienić). Po podłączeniu endpointu ta ścieżka nie działa.
    if (user.app_metadata?.brd_tester === true) return json({ job_id: jobId, status: 'queued', dispatched: false, worker_input: workerInput })
    await db.rpc('finish_job', { p_job: jobId, p_ok: false, p_asset: null, p_error: 'not_connected' })
    return json({ error: 'not_connected', message: 'Generator bitów jeszcze nie jest podłączony. Moneta wróciła na konto.' }, 503)
  }

  const r = await fetch(`https://api.runpod.ai/v2/${endpoint}/run`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: workerInput, policy: { executionTimeout: 600000, ttl: 900000 } }),
  })
  if (!r.ok) {
    console.error('runpod', r.status, await r.text())
    await db.rpc('finish_job', { p_job: jobId, p_ok: false, p_asset: null, p_error: `dispatch_${r.status}` })
    return json({ error: 'dispatch', message: 'Serwer bitów jest zajęty. Moneta wróciła na konto.' }, 503)
  }
  await db.rpc('mark_job_running', { p_job: jobId })
  return json({ job_id: jobId, status: 'running', dispatched: true })
}))
