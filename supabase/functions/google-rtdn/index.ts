// Google Play Real-time Developer Notifications (Pub/Sub push).
// Uwierzytelnienie: ?token= z sekretem RTDN_TOKEN (adres push ustawia się w Google Cloud Pub/Sub).
import { admin, handler, json } from '../_shared/common.ts'
import { applyGoogleSubscription } from '../_shared/store.ts'

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const expected = Deno.env.get('RTDN_TOKEN')
  if (!expected || new URL(req.url).searchParams.get('token') !== expected) return json({ error: 'forbidden' }, 403)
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
  const v = n.voidedPurchaseNotification
  if (v?.purchaseToken) {
    if (v.productType === 1) await db.rpc('store_update_status', { p_platform: 'android', p_original: v.purchaseToken, p_status: 'refunded', p_period_end: new Date().toISOString(), p_auto_renew: false })
    else if (v.orderId) await db.rpc('store_refund_pack', { p_platform: 'android', p_purchase_ref: `gp:${v.orderId}` })
  }
  return json({ ok: true })
}))
