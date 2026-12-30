// Google Play Real-time Developer Notifications (Pub/Sub push).
// Uwierzytelnienie: sekret w adresie push i podpis Google (auth.ts).
import { admin, handler, json } from '../_shared/common.ts'
import { isPermanent } from '../_shared/google-errors.ts'
import { applyGoogleSubscription, googlePackState } from '../_shared/store.ts'
import { pushAuth } from './auth.ts'

const auth = pushAuth((name) => Deno.env.get(name))

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const denied = await auth(req)
  if (denied) return denied
  const b = await req.json().catch(() => null)
  const raw = b?.message?.data
  const n = decode(raw)
  // Zły format nie poprawi się przy ponowieniu.
  if (!n) { console.error('rtdn pominięte: zły format'); return json({ ok: true, skipped: 'invalid' }) }
  if (n.testNotification) return json({ ok: true })
  // 200 = koniec, każdy inny kod = Google ponowi (do 7 dni).
  try {
    return json({ ok: true, result: await apply(n) })
  } catch (e) {
    if (isPermanent(e)) { console.error('rtdn pominięte (błąd trwały):', e); return json({ ok: true, skipped: 'permanent' }) }
    console.error('rtdn do ponowienia:', e)
    return json({ error: 'retry' }, 503)
  }
}))

// deno-lint-ignore no-explicit-any
function decode(raw: unknown): any {
  try {
    const n = JSON.parse(atob(raw as string))
    return n && typeof n === 'object' ? n : null
  } catch { return null }
}

// deno-lint-ignore no-explicit-any
async function apply(n: any): Promise<unknown> {
  const db = admin()
  if (n.subscriptionNotification?.purchaseToken) return await applyGoogleSubscription(db, null, n.subscriptionNotification.purchaseToken)
  // Zwroty: nie wierzymy treści powiadomienia, tylko sprawdzamy stan zakupu w Google Play.
  const v = n.voidedPurchaseNotification
  if (!v?.purchaseToken) return null
  if (v.productType === 1) return await applyGoogleSubscription(db, null, v.purchaseToken)
  const p = await googlePackState(v.purchaseToken)
  if (p?.state !== 1 || !p.orderId) return null
  const { data, error } = await db.rpc('store_refund_pack', { p_platform: 'android', p_purchase_ref: `gp:${p.orderId}` })
  if (error) throw error
  return data
}
