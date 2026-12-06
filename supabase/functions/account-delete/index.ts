// Trwałe usunięcie konta (wymóg App Store 5.1.1(v) i Google Play).
// Kasuje pliki audio użytkownika, potem konto; tabele usuwają się kaskadowo.
// Konto z logowaniem przez Apple: najpierw unieważnia token Apple (kod autoryzacji z aplikacji).
import { admin, handler, json, userFrom } from '../_shared/common.ts'
import { revokeApple } from '../_shared/apple-revoke.ts'

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const user = await userFrom(req)
  if (!user) return json({ error: 'unauthorized' }, 401)
  const body = await req.json().catch(() => ({}))
  if (body?.confirm !== 'USUŃ') return json({ error: 'confirm_required' }, 400)

  // Logowanie przez Apple: unieważnienie tokenu przed usunięciem. Brak potwierdzenia od Apple nie blokuje usunięcia
  // (użytkownik ma prawo usunąć konto) – zapisujemy tylko wynik w logach i w odpowiedzi.
  let apple_revoked: boolean | null = null
  if (user.identities?.some((i) => i.provider === 'apple')) {
    const code = typeof body?.apple_code === 'string' ? body.apple_code : ''
    apple_revoked = false
    if (code) { try { apple_revoked = await revokeApple(code) } catch (e) { console.error('apple revoke', (e as Error).message) } }
    else console.error('apple revoke: brak kodu z aplikacji')
  }

  const db = admin()
  const bucket = db.storage.from('audio')
  let removed = 0
  const walk = async (prefix: string): Promise<void> => {
    for (;;) {
      const { data, error } = await bucket.list(prefix, { limit: 1000 })
      if (error) throw error
      if (!data?.length) return
      const files = data.filter((o) => o.id).map((o) => `${prefix}/${o.name}`)
      for (const d of data.filter((o) => !o.id)) await walk(`${prefix}/${d.name}`)
      if (!files.length) return
      const r = await bucket.remove(files)
      if (r.error) throw r.error
      removed += files.length
      if (data.length < 1000) return
    }
  }
  await walk(user.id)

  const { error } = await db.auth.admin.deleteUser(user.id)
  if (error) throw error
  return json({ ok: true, files_removed: removed, apple_revoked })
}))
