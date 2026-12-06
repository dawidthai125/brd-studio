// Unieważnienie logowania przez Apple przy usuwaniu konta (App Store 5.1.1(v), „Sign in with Apple REST API”).
// Aplikacja przysyła świeży kod autoryzacji; wymieniamy go na token i wysyłamy /auth/revoke.
// Klucz „Sign in with Apple” (.p8) nigdy w repo: sekrety Supabase APPLE_TEAM_ID, APPLE_SIWA_KEY_ID, APPLE_SIWA_KEY_P8
// albo plik apple-siwa.json ({ team_id, key_id, p8 }) w prywatnym schowku private-config (dostęp tylko service_role).
import { importPKCS8, SignJWT } from 'npm:jose@5'
import { admin } from './common.ts'

const APPLE = 'https://appleid.apple.com'

async function clientSecret(clientId: string): Promise<string> {
  let team = Deno.env.get('APPLE_TEAM_ID'), kid = Deno.env.get('APPLE_SIWA_KEY_ID'), p8 = Deno.env.get('APPLE_SIWA_KEY_P8')
  if (!team || !kid || !p8) {
    const { data, error } = await admin().storage.from('private-config').download('apple-siwa.json')
    if (error || !data) throw new Error('apple_siwa_not_configured')
    const c = JSON.parse(await data.text()) as { team_id?: string; key_id?: string; p8?: string }
    team = c.team_id; kid = c.key_id; p8 = c.p8
  }
  if (!team || !kid || !p8) throw new Error('apple_siwa_not_configured')
  const key = await importPKCS8(p8.replace(/\\n/g, '\n').trim(), 'ES256')
  return await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid })
    .setIssuer(team).setSubject(clientId).setAudience(APPLE)
    .setIssuedAt().setExpirationTime('5m')
    .sign(key)
}

async function post(path: string, form: Record<string, string>) {
  const r = await fetch(APPLE + path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) })
  const text = await r.text()
  let body: Record<string, unknown> = {}
  try { body = text ? JSON.parse(text) : {} } catch { /* revoke zwraca pustą odpowiedź */ }
  return { ok: r.ok, status: r.status, body }
}

// Zwraca true, gdy Apple potwierdził unieważnienie.
export async function revokeApple(code: string): Promise<boolean> {
  const clientId = Deno.env.get('APPLE_BUNDLE_ID') ?? 'pl.brdstudio.app'
  const secret = await clientSecret(clientId)
  const t = await post('/auth/token', { client_id: clientId, client_secret: secret, code, grant_type: 'authorization_code' })
  if (!t.ok) { console.error('apple token', t.status, t.body?.error); return false }
  const refresh = t.body.refresh_token as string | undefined, access = t.body.access_token as string | undefined
  const token = refresh ?? access
  if (!token) return false
  const r = await post('/auth/revoke', { client_id: clientId, client_secret: secret, token, token_type_hint: refresh ? 'refresh_token' : 'access_token' })
  if (!r.ok) console.error('apple revoke', r.status, r.body?.error)
  return r.ok
}
