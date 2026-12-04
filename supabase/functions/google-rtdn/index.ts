// Google Play Real-time Developer Notifications (Pub/Sub push).
// Uwierzytelnienie: ?token= z sekretem RTDN_TOKEN (adres push ustawia się w Google Cloud Pub/Sub).
import { admin, handler, json } from '../_shared/common.ts'
import { applyGoogleSubscription, googlePackState } from '../_shared/store.ts'

function same(a: string, b: string) {
  if (a.length !== b.length) return false
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const expected = Deno.env.get('RTDN_TOKEN')
  const got = new URL(req.url).searchParams.get('token') ?? ''
  if (!expected || !same(got, expected)) return json({ error: 'forbidden' }, 403)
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
