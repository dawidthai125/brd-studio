// Uwierzytelnienie powiadomień: 1) ?token= z sekretem RTDN_TOKEN, 2) podpis Google (token OIDC z Pub/Sub).
// RTDN_OIDC_MODE: off (domyślnie, sam klucz) | observe (sprawdza i zapisuje wynik w logu, nie odrzuca) | require (odrzuca).
// RTDN_OIDC_AUDIENCE i RTDN_OIDC_EMAIL muszą być takie same jak w subskrypcji push.
// Pub/Sub ponawia każdą odpowiedź spoza 102/200/201/202/204, więc 403 i 503 nie gubią powiadomienia.
import { json } from '../_shared/common.ts'
import { googleKeys, verifyGooglePush } from '../_shared/google-oidc.ts'

function same(a: string, b: string) {
  if (a.length !== b.length) return false
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

// Zwraca odpowiedź odmowną albo null, gdy żądanie wolno obsłużyć.
export function pushAuth(env: (name: string) => string | undefined, keys = googleKeys()) {
  return async (req: Request): Promise<Response | null> => {
    const expected = env('RTDN_TOKEN')
    const got = new URL(req.url).searchParams.get('token') ?? ''
    if (!expected || !same(got, expected)) return json({ error: 'forbidden' }, 403)

    const mode = env('RTDN_OIDC_MODE') || 'off'
    if (mode === 'off') return null
    const audience = env('RTDN_OIDC_AUDIENCE'), email = env('RTDN_OIDC_EMAIL')
    const observe = mode === 'observe'
    if ((!observe && mode !== 'require') || !audience || !email) {
      console.error('rtdn oidc: zła konfiguracja')
      return observe ? null : json({ error: 'misconfigured' }, 503)
    }

    const r = await verifyGooglePush(req.headers.get('Authorization'), { audience, email }, keys)
    if (r.status === 'ok') { console.log(`rtdn oidc ${mode}: ok`); return null }
    console.error(`rtdn oidc ${mode}: ${r.status} ${r.reason}`)
    if (observe) return null
    return r.status === 'rejected' ? json({ error: 'forbidden' }, 403) : json({ error: 'keys_unavailable' }, 503)
  }
}
