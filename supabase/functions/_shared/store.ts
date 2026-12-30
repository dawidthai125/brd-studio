// Weryfikacja zakupów: Apple (StoreKit 2 JWS, łańcuch do Apple Root CA G3) i Google Play (Android Publisher API).
// Zapis do bazy przez funkcje store_* (migracja 8). Sekrety tylko w zmiennych środowiskowych Supabase.
import type { JWSTransactionDecodedPayload, ResponseBodyV2DecodedPayload } from 'npm:@apple/app-store-server-library@3.1.0'
import { AppleVerifier } from './apple-jws.ts'
import { GoogleApiError, purchaseGone } from './google-errors.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

// Publiczny certyfikat główny Apple (SHA-256 63:34:3A:BF:…:91:79), pobrany z apple.com/certificateauthority.
const APPLE_ROOT_G3 = 'MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA=='

export const BUNDLE_ID = Deno.env.get('APPLE_BUNDLE_ID') ?? 'pl.brdstudio.app'
export const PACKAGE_NAME = Deno.env.get('ANDROID_PACKAGE') ?? 'pl.brdstudio.app'
export const SUB_PRODUCTS = new Set(['brd_studio_monthly', 'brd_studio_yearly', 'brd_studio'])

// ---------- Apple ----------
// Własna weryfikacja na WebCrypto (apple-jws.ts): SignedDataVerifier z biblioteki Apple nie działa w edge-runtime.
function verifiers(): AppleVerifier[] {
  const root = Uint8Array.from(atob(APPLE_ROOT_G3), (c) => c.charCodeAt(0))
  const appId = Number(Deno.env.get('APPLE_APP_ID') ?? '0') || undefined
  const list = [new AppleVerifier(root, 'Sandbox', BUNDLE_ID)]
  // Produkcja wymaga numeru aplikacji z App Store Connect (APPLE_APP_ID).
  if (appId) list.unshift(new AppleVerifier(root, 'Production', BUNDLE_ID, appId))
  return list
}
async function tryAll<T>(fn: (v: AppleVerifier) => Promise<T>): Promise<T> {
  let last: unknown
  for (const v of verifiers()) { try { return await fn(v) } catch (e) { last = e } }
  console.error('apple: weryfikacja podpisu nieudana:', last instanceof Error ? last.message : last)
  throw last ?? new Error('verify_failed')
}
export const appleTransaction = (jws: string) => tryAll((v) => v.transaction<JWSTransactionDecodedPayload>(jws))
export const appleNotification = (payload: string) => tryAll((v) => v.notification<ResponseBodyV2DecodedPayload>(payload))

export function appleIsTrial(t: JWSTransactionDecodedPayload): boolean {
  const x = t as JWSTransactionDecodedPayload & { offerDiscountType?: string; price?: number }
  return x.offerDiscountType === 'FREE_TRIAL' || (t.offerType === 1 && (x.price ?? 0) === 0)
}

// Zapis cofniętej transakcji (zwrot, odebranie przez Apple). Stary dowód zakupu sprzed tej chwili jest potem odrzucany.
export async function recordAppleRevocation(db: SupabaseClient, t: JWSTransactionDecodedPayload, reason: string) {
  const { error } = await db.from('store_revocations').upsert({
    platform: 'ios', original_tx_id: t.originalTransactionId, transaction_id: t.transactionId ?? '',
    revoked_at: new Date(t.revocationDate ?? Date.now()).toISOString(), reason,
  }, { onConflict: 'platform,original_tx_id,transaction_id' })
  // Błąd zapisu = 500, żeby Apple ponowiło powiadomienie (inaczej stary dowód mógłby przywrócić dostęp).
  if (error) { console.error('apple: zapis cofnięcia', error.message); throw new Error('revocation_store_failed') }
}

// Czy dowód zakupu został cofnięty: ta sama transakcja albo transakcja z tej subskrypcji kupiona przed cofnięciem.
async function appleRevoked(db: SupabaseClient, t: JWSTransactionDecodedPayload): Promise<boolean> {
  const { data, error } = await db.from('store_revocations').select('transaction_id, revoked_at')
    .eq('platform', 'ios').eq('original_tx_id', t.originalTransactionId)
  if (error) throw error
  const bought = t.purchaseDate ?? 0
  return (data ?? []).some((r) => r.transaction_id === t.transactionId || bought < new Date(r.revoked_at).getTime())
}

type StoreCfg = { sandbox_full_owners?: string[]; sandbox_pack_limit?: number }
async function storeCfg(db: SupabaseClient): Promise<StoreCfg> {
  const { data } = await db.from('app_config').select('value').eq('key', 'store').maybeSingle()
  return (data?.value ?? {}) as StoreCfg
}

export async function applyAppleTransaction(db: SupabaseClient, owner: string, t: JWSTransactionDecodedPayload) {
  if (t.bundleId !== BUNDLE_ID) throw new Error('bundle_mismatch')
  if (t.appAccountToken && t.appAccountToken.toLowerCase() !== owner.toLowerCase()) throw new Error('account_mismatch')
  const ref = `ios:${t.transactionId}`
  if (t.revocationDate) { await recordAppleRevocation(db, t, 'revocation_in_receipt'); return { revoked: true } }
  if (await appleRevoked(db, t)) return { revoked: true }
  // Zakupy testowe (sandbox: TestFlight, recenzja App Store) nic nie kosztują. Dają dostęp na czas z dowodu (w sandboxie
  // krótki), ale monety tylko kontom testowym z app_config; pozostałym najwyżej kilka pakietów, żeby recenzent widział zakup.
  const sandbox = String(t.environment) === 'Sandbox'
  const cfg = sandbox ? await storeCfg(db) : {}
  const fullTest = sandbox && (cfg.sandbox_full_owners ?? []).some((x) => x.toLowerCase() === owner.toLowerCase())
  const sandboxLimited = sandbox && !fullTest
  if (SUB_PRODUCTS.has(t.productId!)) {
    const expires = t.expiresDate ? new Date(t.expiresDate) : null
    const trial = appleIsTrial(t)
    const status = expires && expires > new Date() ? (trial ? 'trial' : 'active') : 'expired'
    const { data, error } = await db.rpc('store_apply_subscription', {
      p_owner: owner, p_platform: 'ios', p_product: t.productId, p_original: t.originalTransactionId,
      p_status: status, p_trial_end: trial ? expires?.toISOString() : null, p_period_end: expires?.toISOString() ?? null,
      p_auto_renew: true, p_paid_ref: trial || status === 'expired' || sandboxLimited ? null : ref,
    })
    if (error) throw error
    return data
  }
  // Monety kupuje się tylko w aplikacji, która zawsze podaje appAccountToken – bez niego zakup nie jest przypisany do konta.
  if (!t.appAccountToken) throw new Error('account_mismatch')
  if (sandboxLimited) {
    // Limit sprawdza baza pod blokadą konta – równoległe żądania go nie przekroczą.
    const { error: e1 } = await db.rpc('store_sandbox_pack_claim', { p_owner: owner, p_ref: ref })
    if (e1) throw e1
  }
  const { data, error } = await db.rpc('store_grant_pack', { p_owner: owner, p_platform: 'ios', p_product: t.productId, p_ref: ref })
  if (error) throw error
  return data
}

// ---------- Google Play ----------
let gToken: { value: string; exp: number } | null = null
async function googleAccessToken(): Promise<string> {
  if (gToken && gToken.exp > Date.now() + 60_000) return gToken.value
  const raw = Deno.env.get('GOOGLE_PLAY_SERVICE_ACCOUNT')
  if (!raw) throw new Error('google_not_configured')
  const sa = JSON.parse(raw.trim().startsWith('{') ? raw : atob(raw))
  const b64u = (s: string | Uint8Array) => btoa(typeof s === 'string' ? s : String.fromCharCode(...s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const now = Math.floor(Date.now() / 1000)
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const body = b64u(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }))
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`)))
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${b64u(sig)}` }),
  })
  if (!r.ok) throw new Error(`google_oauth_${r.status}`)
  const j = await r.json()
  gToken = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 }
  return gToken.value
}
async function gapi(path: string, method = 'GET') {
  const r = await fetch(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE_NAME}/${path}`, {
    method, headers: { Authorization: `Bearer ${await googleAccessToken()}`, 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined,
  })
  if (!r.ok) throw new GoogleApiError(r.status, (await r.text()).slice(0, 200))
  // Ucięta odpowiedź na odczyt to błąd: pusty obiekt wyglądałby jak wygasła subskrypcja.
  return method === 'GET' ? r.json() : r.json().catch(() => ({}))
}

const G_STATUS: Record<string, string> = {
  SUBSCRIPTION_STATE_ACTIVE: 'active', SUBSCRIPTION_STATE_IN_GRACE_PERIOD: 'grace', SUBSCRIPTION_STATE_ON_HOLD: 'billing_retry',
  SUBSCRIPTION_STATE_PAUSED: 'expired', SUBSCRIPTION_STATE_CANCELED: 'active', SUBSCRIPTION_STATE_EXPIRED: 'expired',
}

// owner = null: wywołanie z powiadomienia (RTDN) – właściciel z bazy lub z obfuscatedExternalAccountId.
export async function applyGoogleSubscription(db: SupabaseClient, owner: string | null, token: string) {
  const read = () => gapi(`purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`)
  let s = await read()
  if (owner) return await writeGoogleSubscription(db, owner, token, s)
  // Powiadomienie (także spóźnione lub ponowione) zapisuje stan odczytany teraz, a nie treść powiadomienia. Po zapisie
  // sprawdzamy, czy stan w Google się nie zmienił: inaczej wolniejsze z dwóch powiadomień cofnęłoby nowszy zapis.
  for (let i = 0; i < 3; i++) {
    // Subskrypcja zastąpiona nowym planem ma ten sam wiersz co nowa, więc jej wygaśnięcie nie może go nadpisać.
    if (s.canceledStateContext?.replacementCancellation) return { replaced: true }
    const result = await writeGoogleSubscription(db, null, token, s)
    const next = await read()
    if (stateKey(next) === stateKey(s)) return result
    s = next
  }
  throw new Error('google_state_changing')
}

// deno-lint-ignore no-explicit-any
type GoogleSubscription = any
const stateKey = (s: GoogleSubscription) => JSON.stringify([s.subscriptionState, s.lineItems, s.latestOrderId, s.linkedPurchaseToken, s.canceledStateContext])

async function writeGoogleSubscription(db: SupabaseClient, owner: string | null, token: string, s: GoogleSubscription) {
  const item = s.lineItems?.[0] ?? {}
  const acct = s.externalAccountIdentifiers?.obfuscatedExternalAccountId as string | undefined
  if (owner && acct && acct.toLowerCase() !== owner.toLowerCase()) throw new Error('account_mismatch')
  const original = (s.linkedPurchaseToken as string | undefined) ?? token
  let who = owner ?? acct ?? null
  if (!who) {
    const { data, error } = await db.from('subscriptions').select('owner_id').eq('platform', 'android').in('original_tx_id', [token, original]).limit(1)
    if (error) throw error
    who = data?.[0]?.owner_id ?? null
  }
  if (!who) throw new Error('owner_unknown')
  const expires = item.expiryTime ? new Date(item.expiryTime) : null
  const trial = !!item.offerPhase?.freeTrial
  let status = G_STATUS[s.subscriptionState] ?? 'expired'
  if (status === 'active' && expires && expires <= new Date()) status = 'expired'
  if (status === 'active' && trial) status = 'trial'
  // Plan roczny na Androidzie to plan bazowy „yearly” tego samego produktu – baza rozpoznaje go po „brd_studio:yearly”.
  const product = (item.productId ?? 'brd_studio') + (item.offerDetails?.basePlanId === 'yearly' ? ':yearly' : '')
  const { data, error } = await db.rpc('store_apply_subscription', {
    p_owner: who, p_platform: 'android', p_product: product, p_original: original,
    p_status: status, p_trial_end: trial ? expires?.toISOString() : null, p_period_end: expires?.toISOString() ?? null,
    p_auto_renew: item.autoRenewingPlan?.autoRenewEnabled ?? false,
    p_paid_ref: !trial && (status === 'active' || status === 'grace') && s.latestOrderId ? `gp:${s.latestOrderId}` : null,
  })
  if (error) throw error
  if (s.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_PENDING' && item.productId) {
    await gapi(`purchases/subscriptions/${item.productId}/tokens/${encodeURIComponent(token)}:acknowledge`, 'POST').catch((e) => console.error('ack', e))
  }
  return data
}

// Stan zakupu pakietu (0 = kupiony, 1 = anulowany, 2 = oczekuje); null, gdy token nie pasuje do żadnego pakietu.
export async function googlePackState(token: string): Promise<{ productId: string; state: number; orderId: string } | null> {
  for (const productId of ['brd_coins_10', 'brd_coins_50']) {
    try {
      const p = await gapi(`purchases/products/${productId}/tokens/${encodeURIComponent(token)}`)
      return { productId, state: p.purchaseState, orderId: p.orderId }
    } catch (e) { if (!purchaseGone(e)) throw e /* inny produkt */ }
  }
  return null
}

export async function applyGooglePack(db: SupabaseClient, owner: string, productId: string, token: string) {
  const p = await gapi(`purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}`)
  if (p.purchaseState !== 0) throw new Error('not_purchased')
  if (!p.obfuscatedExternalAccountId || p.obfuscatedExternalAccountId.toLowerCase() !== owner.toLowerCase()) throw new Error('account_mismatch')
  const { data, error } = await db.rpc('store_grant_pack', { p_owner: owner, p_platform: 'android', p_product: productId, p_ref: `gp:${p.orderId}` })
  if (error) throw error
  if (p.consumptionState === 0) await gapi(`purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}:consume`, 'POST').catch((e) => console.error('consume', e))
  return data
}
