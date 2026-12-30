// Google Play Real-time Developer Notifications (Pub/Sub push).
// Uwierzytelnienie: sekret w adresie push i podpis Google (auth.ts).
import { admin, handler, json } from '../_shared/common.ts'
import { applyGoogleSubscription, googlePackState } from '../_shared/store.ts'
import { pushAuth } from './auth.ts'

const auth = pushAuth((name) => Deno.env.get(name))

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const denied = await auth(req)
  if (denied) return denied
  const b = await req.json().catch(() => null)
  const raw = b?.message?.data
  if (!raw) return json({ error: 'invalid' }, 400)
  const n = JSON.parse(atob(raw))
  const db = admin()
  if (n.testNotification) return json({ ok: true })
  if (n.subscriptionNotification?.purchaseToken) {
    try { return json({ ok: true, result: await applyGoogleSubscription(db, null, n.subscriptionNotification.purchaseToken) }) }
    catch (e) { console.error('rtdn', e); return json({ ok: true, skipped: String(e).slice(0, 100) }) }
  }
  // Zwroty: nie wierzymy treści powiadomienia, tylko sprawdzamy stan zakupu w Google Play.
  const v = n.voidedPurchaseNotification
  if (v?.purchaseToken) {
    if (v.productType === 1) {
      await applyGoogleSubscription(db, null, v.purchaseToken).catch((e) => console.error('rtdn void sub', e))
    } else {
      const p = await googlePackState(v.purchaseToken)
      if (p && p.state === 1 && p.orderId) await db.rpc('store_refund_pack', { p_platform: 'android', p_purchase_ref: `gp:${p.orderId}` })
    }
  }
  return json({ ok: true })
}))
