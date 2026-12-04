// Wynik od workera GPU. Uwierzytelnienie: token HMAC zadania (bez JWT).
import { admin, handler, json } from '../_shared/common.ts'
import { checkToken } from '../_shared/beat.ts'

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const b = await req.json().catch(() => null) as Record<string, any> | null
  if (!b || typeof b.job_id !== 'string' || typeof b.token !== 'string') return json({ error: 'invalid' }, 400)
  if (!(await checkToken(b.job_id, b.token))) return json({ error: 'forbidden' }, 403)

  const db = admin()
  const { data: job } = await db.from('jobs').select('id, owner_id, project_id, params, status').eq('id', b.job_id).maybeSingle()
  if (!job) return json({ error: 'not_found' }, 404)
  if (!['queued', 'running'].includes(job.status)) return json({ ok: true, already: job.status })

  if (b.status === 'running') { await db.rpc('mark_job_running', { p_job: job.id }); return json({ ok: true }) }

  if (!b.ok) {
    await db.rpc('finish_job', { p_job: job.id, p_ok: false, p_asset: null, p_error: String(b.error ?? 'worker_failed') })
    return json({ ok: true, refunded: true })
  }

  const path = `${job.owner_id}/beat/${job.id}.mp3`
  const { data: files } = await db.storage.from('audio').list(`${job.owner_id}/beat`, { search: `${job.id}.mp3` })
  if (!files?.some((f) => f.name === `${job.id}.mp3`)) {
    await db.rpc('finish_job', { p_job: job.id, p_ok: false, p_asset: null, p_error: 'file_missing' })
    return json({ error: 'file_missing' }, 400)
  }

  const m = (b.metrics ?? {}) as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : null)
  const p = job.params as Record<string, any>
  const name = (p.prompt as string)?.slice(0, 40) || p.style
  const { data: asset, error } = await db.from('assets').insert({
    owner_id: job.owner_id, project_id: job.project_id, kind: 'beat', source: 'ace', storage_path: path,
    duration_s: num(m.duration),
    meta: { name, style: p.style, generated: true, bpm: num(m.bpm) ?? p.bpm, key: (m.key as string) ?? p.key, lufs: num(m.lufs), true_peak: num(m.true_peak), seed: m.seed ?? null },
  }).select('id').single()
  if (error) throw error
  if (job.project_id) {
    await db.from('projects').update({ beat_asset_id: asset.id, bpm: num(m.bpm) ?? p.bpm, musical_key: (m.key as string) ?? p.key }).eq('id', job.project_id)
  }
  await db.rpc('finish_job', { p_job: job.id, p_ok: true, p_asset: asset.id, p_error: null })
  return json({ ok: true, asset_id: asset.id })
}))
