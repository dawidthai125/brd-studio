// deno test --allow-net=127.0.0.1 supabase/functions/google-rtdn/auth.test.ts
// Klucze powstają w teście, a „serwer kluczy Google” działa na 127.0.0.1. Bez sieci, bazy i sekretów.
import { exportJWK, generateKeyPair, SignJWT } from 'npm:jose@6.3.1'
import { googleKeys } from '../_shared/google-oidc.ts'
import { pushAuth } from './auth.ts'

const AUD = 'https://example.test/google-rtdn', EMAIL = 'push@example.test', SECRET = 'sekret-testowy'
const good = await generateKeyPair('RS256'), other = await generateKeyPair('RS256')
const jwks = { keys: [{ ...await exportJWK(good.publicKey), kid: 'k1', alg: 'RS256', use: 'sig' }] }

type Opts = { aud?: string; email?: string; verified?: boolean; iss?: string; exp?: number; kid?: string; key?: CryptoKey }
function token(o: Opts = {}) {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({ email: o.email ?? EMAIL, email_verified: o.verified ?? true })
    .setProtectedHeader({ alg: 'RS256', kid: o.kid ?? 'k1' }).setIssuer(o.iss ?? 'https://accounts.google.com')
    .setAudience(o.aud ?? AUD).setIssuedAt(now - 7200).setExpirationTime(o.exp ?? now + 3600).sign(o.key ?? good.privateKey)
}

type Call = { mode?: string; bearer?: string; secret?: string; certs?: () => Response; env?: Record<string, string> }
// Zwraca kod odmowy albo 200, gdy żądanie przeszło dalej.
async function call({ mode = 'require', bearer, secret = SECRET, certs = () => Response.json(jwks), env = {} }: Call) {
  let fetched = 0
  const srv = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, () => { fetched++; return certs() })
  const vars: Record<string, string> = { RTDN_TOKEN: SECRET, RTDN_OIDC_MODE: mode, RTDN_OIDC_AUDIENCE: AUD, RTDN_OIDC_EMAIL: EMAIL, ...env }
  try {
    const auth = pushAuth((n) => vars[n], googleKeys(`http://127.0.0.1:${srv.addr.port}/certs`))
    const r = await auth(new Request(`https://example.test/google-rtdn?token=${secret}`, {
      method: 'POST', headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
    }))
    await r?.body?.cancel()
    return { status: r?.status ?? 200, fetched }
  } finally { await srv.shutdown() }
}
async function expect(status: number, c: Call) {
  const r = await call(c)
  if (r.status !== status) throw new Error(`oczekiwano ${status}, jest ${r.status}`)
  return r
}
const now = () => Math.floor(Date.now() / 1000)

Deno.test('poprawny token', async () => { await expect(200, { bearer: await token() }) })
Deno.test('poprawny token, issuer bez https', async () => { await expect(200, { bearer: await token({ iss: 'accounts.google.com' }) }) })
Deno.test('zły podpis', async () => { await expect(403, { bearer: await token({ key: other.privateKey }) }) })
Deno.test('nieznany klucz', async () => { await expect(403, { bearer: await token({ kid: 'obcy' }) }) })
Deno.test('zmieniona treść po podpisaniu', async () => {
  const p = (await token({ email: 'zly@example.test' })).split('.'), g = (await token()).split('.')
  await expect(403, { bearer: [g[0], p[1], g[2]].join('.') })
})
Deno.test('zły audience', async () => { await expect(403, { bearer: await token({ aud: 'https://inny.test' }) }) })
Deno.test('zły issuer', async () => { await expect(403, { bearer: await token({ iss: 'https://inny.test' }) }) })
Deno.test('zły e-mail', async () => { await expect(403, { bearer: await token({ email: 'zly@example.test' }) }) })
Deno.test('e-mail niepotwierdzony', async () => { await expect(403, { bearer: await token({ verified: false }) }) })
Deno.test('wygasły', async () => { await expect(403, { bearer: await token({ exp: now() - 120 }) }) })
Deno.test('brak tokenu', async () => { await expect(403, {}) })
Deno.test('śmieci zamiast tokenu', async () => { await expect(403, { bearer: 'abc' }) })
Deno.test('algorytm HS256 odrzucony', async () => {
  const bearer = await new SignJWT({ email: EMAIL, email_verified: true }).setProtectedHeader({ alg: 'HS256', kid: 'k1' })
    .setIssuer('https://accounts.google.com').setAudience(AUD).setIssuedAt().setExpirationTime('1h').sign(new Uint8Array(32))
  await expect(403, { bearer })
})

Deno.test('klucze Google: błąd 500 daje ponowienie', async () => {
  await expect(503, { bearer: await token(), certs: () => new Response('x', { status: 500 }) })
})
Deno.test('klucze Google: zła treść daje ponowienie', async () => {
  await expect(503, { bearer: await token(), certs: () => new Response('<html>') })
  await expect(503, { bearer: await token(), certs: () => Response.json({ inne: 1 }) })
})
Deno.test('klucze Google: brak połączenia daje ponowienie, potem ten sam token przechodzi', async () => {
  const probe = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, () => new Response())
  const port = probe.addr.port
  await probe.shutdown()
  const vars: Record<string, string> = { RTDN_TOKEN: SECRET, RTDN_OIDC_MODE: 'require', RTDN_OIDC_AUDIENCE: AUD, RTDN_OIDC_EMAIL: EMAIL }
  const auth = pushAuth((n) => vars[n], googleKeys(`http://127.0.0.1:${port}/certs`))
  const bearer = await token()
  const req = () => new Request(`https://example.test/google-rtdn?token=${SECRET}`, { method: 'POST', headers: { Authorization: `Bearer ${bearer}` } })
  const first = await auth(req())
  await first?.body?.cancel()
  if (first?.status !== 503) throw new Error(`oczekiwano 503, jest ${first?.status}`)
  const srv = Deno.serve({ hostname: '127.0.0.1', port, onListen() {} }, () => Response.json(jwks))
  try { if (await auth(req()) !== null) throw new Error('ponowienie nie przeszło') } finally { await srv.shutdown() }
})

Deno.test('zły klucz w adresie: 403 mimo dobrego tokenu, bez pytania o klucze Google', async () => {
  const r = await expect(403, { bearer: await token(), secret: 'zly' })
  if (r.fetched) throw new Error('pobrano klucze przed sprawdzeniem sekretu')
})
Deno.test('off i brak ustawienia: działa jak dotąd', async () => {
  await expect(200, { mode: 'off' })
  await expect(200, { mode: '' })
  await expect(403, { mode: 'off', secret: 'zly' })
})
Deno.test('observe: niczego nie odrzuca, ale sekret nadal obowiązuje', async () => {
  await expect(200, { mode: 'observe' })
  await expect(200, { mode: 'observe', bearer: await token({ key: other.privateKey }) })
  await expect(200, { mode: 'observe', bearer: await token(), certs: () => new Response('x', { status: 500 }) })
  await expect(403, { mode: 'observe', secret: 'zly' })
})
Deno.test('require bez pełnej konfiguracji lub literówka w trybie: 503, nie przepuszcza', async () => {
  await expect(503, { bearer: await token(), env: { RTDN_OIDC_EMAIL: '' } })
  await expect(503, { bearer: await token(), env: { RTDN_OIDC_AUDIENCE: '' } })
  await expect(503, { bearer: await token(), mode: 'requrie' })
})
