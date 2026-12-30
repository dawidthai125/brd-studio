// deno test --allow-env --allow-read --allow-sys supabase/functions/google-rtdn/retry.test.ts
// Cała funkcja google-rtdn na prawdziwych migracjach (Postgres w pamięci). Google Play jest udawany, bez sieci i sekretów.
import { PGlite } from 'npm:@electric-sql/pglite@0.6.4'

const pg = await PGlite.create()
await pg.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create schema storage; create schema extensions; create schema cron;
  create table auth.users (id uuid primary key, email text, phone text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}',
    email_confirmed_at timestamptz, phone_confirmed_at timestamptz, created_at timestamptz default now(), is_anonymous boolean default false);
  create table auth.identities (id uuid, user_id uuid, provider text, provider_id text, identity_data jsonb);
  create function auth.uid() returns uuid language sql as 'select null::uuid';
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid, bucket_id text, name text, owner uuid, metadata jsonb, created_at timestamptz);
  create function storage.foldername(text) returns text[] language sql as 'select string_to_array($1, ''/'')';
  create function cron.schedule(text, text, text) returns bigint language sql as 'select 1::bigint';
  create function extensions.gen_random_bytes(int) returns bytea language sql as 'select ''x''::bytea';
  create function extensions.hmac(text, text, text) returns bytea language sql as 'select ''x''::bytea';`)
const dir = new URL('../../migrations/', import.meta.url)
for (const f of [...Deno.readDirSync(dir)].map((x) => x.name).sort()) {
  await pg.exec(Deno.readTextFileSync(new URL(f, dir)).replace(/create extension[^;]*;/gi, ''))
}

// ---------- Udawane Google Play i REST bazy ----------
const NET = () => { throw new TypeError('brak sieci') }
const google = new Map<string, unknown>()                      // token → odpowiedź API
let googleFault: (() => Response) | null = null, dbFault: (() => Response) | null = null
let beforeWrite: (() => Promise<void>) | null = null           // wykonywane raz, tuż przed zapisem do bazy
let calls = 0
const lit = (v: unknown) => v === null || v === undefined ? 'null' : `'${String(v).replaceAll("'", "''")}'`

globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input, init), url = new URL(req.url)
  if (url.host === 'oauth2.googleapis.com') return Response.json({ access_token: 'x', expires_in: 3600 })
  if (url.host === 'androidpublisher.googleapis.com') {
    calls++
    if (googleFault) return googleFault()
    if (req.method === 'POST') return new Response('')
    const m = /purchases\/(?:subscriptionsv2|products\/([^/]+))\/tokens\/(.+)$/.exec(url.pathname)!
    const s = google.get(m[1] ? `${m[1]}/${m[2]}` : m[2])
    return s ? Response.json(s) : new Response('{"error":"Invalid Value"}', { status: 400 })
  }
  if (url.host !== 'db.test') throw new Error(`nieoczekiwane połączenie: ${url.host}`)
  const hook = beforeWrite; beforeWrite = null
  if (hook) await hook()
  if (dbFault) return dbFault()
  try {
    const rpc = /\/rpc\/(\w+)$/.exec(url.pathname)?.[1]
    if (rpc) {
      const args = Object.entries(await req.json()).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')
      return Response.json((await pg.query<{ r: unknown }>(`select public.${rpc}(${args}) r`)).rows[0].r)
    }
    const tokens = /\((.*)\)/.exec(url.searchParams.get('original_tx_id')!)![1].split(',').map(lit)
    return Response.json((await pg.query(`select owner_id from public.subscriptions where platform = 'android' and original_tx_id in (${tokens})`)).rows)
  } catch (e) {
    const { code, message } = e as { code: string; message: string }
    return Response.json({ code, message }, { status: 400 })
  }
}

const rsa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign'])
const pkcs8 = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('pkcs8', rsa.privateKey))))
for (const [k, v] of Object.entries({
  RTDN_TOKEN: 's', RTDN_OIDC_MODE: 'off', SUPABASE_URL: 'http://db.test', SUPABASE_SERVICE_ROLE_KEY: 'x',
  GOOGLE_PLAY_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'a@example.test', private_key: pkcs8 }),
})) Deno.env.set(k, v)
let fn!: (r: Request) => Promise<Response>
Object.defineProperty(Deno, 'serve', { value: (h: typeof fn) => { fn = h } })
await import('./index.ts')

// ---------- Pomocnicze ----------
const DAY = 86_400_000
const post = async (body: string) => {
  const r = await fn(new Request('https://example.test/google-rtdn?token=s', { method: 'POST', body }))
  return { status: r.status, body: await r.json() }
}
const push = (n: unknown) => post(JSON.stringify({ message: { data: btoa(JSON.stringify(n)) } }))
const sub = (purchaseToken: string) => push({ subscriptionNotification: { purchaseToken, notificationType: 2 } })
const voided = (purchaseToken: string, productType: number) => push({ voidedPurchaseNotification: { purchaseToken, productType } })
async function user() {
  const id = crypto.randomUUID()
  await pg.query('insert into auth.users (id, email) values ($1, $2)', [id, `${id}@example.test`])
  return id
}
// deno-lint-ignore no-explicit-any
const purchase = (owner: string, order: string, days: number, more: Record<string, any> = {}) => ({
  subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', latestOrderId: order, acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
  externalAccountIdentifiers: { obfuscatedExternalAccountId: owner },
  lineItems: [{ productId: 'brd_studio', expiryTime: new Date(Date.now() + days * DAY).toISOString(), autoRenewingPlan: { autoRenewEnabled: true }, offerDetails: { basePlanId: 'monthly' } }],
  ...more,
})
const coins = async (o: string) => (await pg.query<{ b: number }>('select coalesce(sum(delta), 0)::int b from public.coin_ledger where owner_id = $1', [o])).rows[0].b
const row = async (t: string) => (await pg.query<{ status: string; plan: string; auto_renew: boolean }>('select status, plan, auto_renew from public.subscriptions where original_tx_id = $1', [t])).rows[0]
function eq(got: unknown, want: unknown, what = '') {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what} jest ${JSON.stringify(got)}, ma być ${JSON.stringify(want)}`)
}
const quiet = (name: string, body: () => Promise<void>) => Deno.test(name, async () => {
  const e = console.error; console.error = () => {}
  try { await body() } finally { console.error = e; googleFault = dbFault = beforeWrite = null }
})

// ---------- Przejściowe: 503, a ponowienie kończy sprawę ----------
for (const [name, fault] of Object.entries<() => Response>({
  'sieć': NET, '429': () => new Response('', { status: 429 }), '500': () => new Response('', { status: 500 }),
  '503': () => new Response('', { status: 503 }), '403 (nasz dostęp)': () => new Response('', { status: 403 }),
  'ucięta odpowiedź 200': () => new Response('{"subscr'),
})) {
  quiet(`Google ${name}: ponowienie, potem jeden zapis`, async () => {
    const o = await user(), t = `g-${name.replace(/\W/g, '')}-${o}`
    google.set(t, purchase(o, `GPA.${t}`, 30))
    googleFault = fault
    eq((await sub(t)).status, 503); eq(await row(t), undefined, 'wiersz')
    googleFault = null
    eq((await sub(t)).status, 200); eq((await row(t)).status, 'active'); eq(await coins(o), 5, 'monety')
  })
}
for (const [name, fault] of Object.entries<() => Response>({
  'brak połączenia': NET, 'błąd 500': () => Response.json({ message: 'x' }, { status: 500 }),
  'limit czasu zapytania': () => Response.json({ code: '57014', message: 'statement timeout' }, { status: 500 }),
})) {
  quiet(`Baza ${name}: ponowienie, potem jeden zapis`, async () => {
    const o = await user(), t = `d-${o}`
    google.set(t, purchase(o, `GPA.${t}`, 30))
    dbFault = fault
    eq((await sub(t)).status, 503)
    dbFault = null
    eq((await sub(t)).status, 200); eq(await coins(o), 5, 'monety')
  })
}
quiet('Baza niedostępna przy szukaniu właściciela: ponowienie, nie „nieznany właściciel”', async () => {
  const t = 'bez-konta-db'
  google.set(t, purchase('', 'GPA.x', 30, { externalAccountIdentifiers: undefined }))
  dbFault = () => Response.json({ message: 'x' }, { status: 500 })
  eq((await sub(t)).status, 503)
})

// ---------- Trwałe: 200 i koniec ----------
quiet('Token zakupu nie istnieje (400, 404, 410): 200', async () => {
  for (const status of [400, 404, 410]) {
    googleFault = () => new Response('', { status })
    eq(await sub('nie-ma'), { status: 200, body: { ok: true, skipped: 'permanent' } })
    eq((await voided('nie-ma', 1)).status, 200); eq((await voided('nie-ma', 2)).status, 200)
  }
})
quiet('Zły format: 200 bez pytania Google', async () => {
  const before = calls
  for (const b of ['', 'nie json', '{}', '{"message":{"data":"%%%"}}', `{"message":{"data":"${btoa('nie json')}"}}`, `{"message":{"data":"${btoa('null')}"}}`]) {
    eq(await post(b), { status: 200, body: { ok: true, skipped: 'invalid' } }, b)
  }
  eq(calls, before, 'zapytania do Google')
})
quiet('Nieznany właściciel, usunięte konto, zły identyfikator konta, cudza subskrypcja: 200', async () => {
  google.set('bez-konta', purchase('', 'GPA.1', 30, { externalAccountIdentifiers: undefined }))
  google.set('usuniete', purchase(crypto.randomUUID(), 'GPA.2', 30))
  google.set('zly-uuid', purchase('abc', 'GPA.3', 30))
  for (const t of ['bez-konta', 'usuniete', 'zly-uuid']) eq((await sub(t)).body, { ok: true, skipped: 'permanent' }, t)
  const a = await user(), b = await user()
  google.set('cudza', purchase(a, 'GPA.4', 30)); await sub('cudza')
  google.set('cudza', purchase(b, 'GPA.5', 30))
  eq((await sub('cudza')).body, { ok: true, skipped: 'permanent' }); eq(await coins(b), 0, 'monety')
})

// ---------- Powtórki i kolejność ----------
quiet('To samo powiadomienie 5 razy, także równolegle: monety raz', async () => {
  const o = await user(), t = `x5-${o}`
  google.set(t, purchase(o, `GPA.${t}`, 30))
  await sub(t); await sub(t)
  await Promise.all([sub(t), sub(t), sub(t)])
  eq(await coins(o), 5, 'monety')
  google.set(t, purchase(o, `GPA.${t}..0`, 60))
  await sub(t); await sub(t)
  eq(await coins(o), 10, 'monety po odnowieniu')
})
quiet('Zapis udany, ale odpowiedź nie doszła: ponowienie nie nalicza drugi raz', async () => {
  const o = await user(), t = `po-${o}`
  google.set(t, purchase(o, `GPA.${t}`, 30))
  // Zapis się uda, a Google padnie przy odczycie kontrolnym po zapisie.
  beforeWrite = () => { googleFault = NET; return Promise.resolve() }
  eq((await sub(t)).status, 503); eq(await coins(o), 5, 'monety po pierwszej próbie')
  googleFault = null
  eq((await sub(t)).status, 200); eq(await coins(o), 5, 'monety po ponowieniu')
})
quiet('Spóźnione ponowienie zapisuje stan bieżący, nie ten z chwili wysłania', async () => {
  const o = await user(), t = `late-${o}`
  google.set(t, purchase(o, `GPA.${t}`, 30))
  googleFault = NET; eq((await sub(t)).status, 503); googleFault = null
  google.set(t, purchase(o, `GPA.${t}`, -1, { subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED' }))
  await sub(t); eq((await row(t)).status, 'expired')
  await sub(t); eq((await row(t)).status, 'expired'); eq(await coins(o), 0, 'monety')
})
quiet('Dwa naraz: wolniejsze z odczytem sprzed zmiany nie cofa nowszego stanu', async () => {
  const o = await user(), t = `race-${o}`
  google.set(t, purchase(o, `GPA.${t}`, 30))
  beforeWrite = async () => {
    google.set(t, purchase(o, `GPA.${t}`, -1, { subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED' }))
    eq((await sub(t)).status, 200); eq((await row(t)).status, 'expired', 'szybsze')
  }
  eq((await sub(t)).status, 200); eq((await row(t)).status, 'expired', 'po wolniejszym')
})
quiet('Zmiana planu: spóźnione wygaśnięcie starego tokenu nie gasi nowego planu', async () => {
  const o = await user(), old = `old-${o}`, neu = `new-${o}`
  google.set(old, purchase(o, `GPA.${old}`, 30)); await sub(old)
  const y = purchase(o, `GPA.${neu}`, 365, { linkedPurchaseToken: old })
  y.lineItems[0].offerDetails.basePlanId = 'yearly'
  google.set(neu, y); await sub(neu)
  const after = await coins(o)
  google.set(old, purchase(o, `GPA.${old}`, -1, { subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED', canceledStateContext: { replacementCancellation: {} } }))
  eq((await sub(old)).body.result, { replaced: true })
  eq(await row(old), { status: 'active', plan: 'yearly', auto_renew: true }); eq(await coins(o), after, 'monety')
})

// ---------- Zwroty ----------
quiet('Zwrot pakietu: awaria Google lub bazy = ponowienie, monety zabrane raz', async () => {
  const o = await user(), t = `pack-${o}`, ref = `gp:GPA.${t}`
  await pg.query(`select public.store_grant_pack($1, 'android', 'brd_coins_50', $2)`, [o, ref])
  await pg.query(`select public.coins_apply($1, 7, 'purchase', 'inny-zakup')`, [o])
  const all = await coins(o)
  google.set(`brd_coins_50/${t}`, { purchaseState: 1, orderId: `GPA.${t}` })
  googleFault = () => new Response('', { status: 500 }); eq((await voided(t, 2)).status, 503); googleFault = null
  dbFault = NET; eq((await voided(t, 2)).status, 503); dbFault = null
  eq(await coins(o), all, 'monety przed zwrotem')
  eq((await voided(t, 2)).status, 200); eq((await voided(t, 2)).status, 200)
  eq(await coins(o), 7, 'monety po zwrocie')
})
quiet('Unieważniona subskrypcja: awaria = ponowienie, potem wygasa', async () => {
  const o = await user(), t = `void-${o}`
  google.set(t, purchase(o, `GPA.${t}`, 30)); await sub(t)
  google.set(t, purchase(o, `GPA.${t}`, -1, { subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED' }))
  googleFault = NET; eq((await voided(t, 1)).status, 503); googleFault = null
  eq((await voided(t, 1)).status, 200); eq((await row(t)).status, 'expired')
})
quiet('Powiadomienie testowe i nieobsługiwany typ: 200', async () => {
  eq((await push({ testNotification: {} })).status, 200); eq((await push({ oneTimeProductNotification: {} })).status, 200)
})
