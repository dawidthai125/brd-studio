// App Store Server Notifications v2: odnowienia, wygaśnięcia, zwroty. Adres podaje się w App Store Connect.
// Uwierzytelnienie: podpis JWS Apple (łańcuch do Apple Root CA G3).
import { admin, handler, json } from '../_shared/common.ts'
import { appleNotification, appleTransaction, applyAppleTransaction, recordAppleRevocation, SUB_PRODUCTS } from '../_shared/store.ts'

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const b = await req.json().catch(() => null)
  if (!b?.signedPayload) return json({ error: 'invalid' }, 400)
  let n
  try { n = await appleNotification(b.signedPayload) } catch { return json({ error: 'invalid_signature' }, 400) }
  const type = n.notificationType as string, sub = n.subtype as string | undefined
  console.log('apple', type, sub ?? '')
  if (type === 'TEST' || !n.data?.signedTransactionInfo) return json({ ok: true })

  const t = await appleTransaction(n.data.signedTransactionInfo)
  const db = admin()
  const isSub = SUB_PRODUCTS.has(t.productId!)
  let owner = t.appAccountToken ?? null
  if (!owner && isSub) {
    const { data } = await db.from('subscriptions').select('owner_id').eq('platform', 'ios').eq('original_tx_id', t.originalTransactionId).maybeSingle()
    owner = data?.owner_id ?? null
  }

  switch (type) {
    case 'SUBSCRIBED': case 'DID_RENEW': case 'OFFER_REDEEMED': case 'DID_CHANGE_RENEWAL_PREF': case 'ONE_TIME_CHARGE':
      if (!owner) { console.error('apple: brak właściciela', t.originalTransactionId); return json({ ok: true, skipped: 'owner_unknown' }) }
      return json({ ok: true, result: await applyAppleTransaction(db, owner, t) })
    case 'DID_FAIL_TO_RENEW':
      await db.rpc('store_update_status', { p_platform: 'ios', p_original: t.originalTransactionId, p_status: sub === 'GRACE_PERIOD' ? 'grace' : 'billing_retry', p_period_end: null, p_auto_renew: null })
      break
    case 'EXPIRED': case 'GRACE_PERIOD_EXPIRED':
      await db.rpc('store_update_status', { p_platform: 'ios', p_original: t.originalTransactionId, p_status: 'expired', p_period_end: null, p_auto_renew: false })
      break
    case 'DID_CHANGE_RENEWAL_STATUS':
      await db.from('subscriptions').update({ auto_renew: sub === 'AUTO_RENEW_ENABLED' }).eq('platform', 'ios').eq('original_tx_id', t.originalTransactionId)
      break
    case 'REFUND': case 'REVOKE':
      // Najpierw zapis cofnięcia: stary dowód zakupu przesłany później z aplikacji nie przywróci dostępu.
      await recordAppleRevocation(db, t, type.toLowerCase())
      if (isSub) await db.rpc('store_update_status', { p_platform: 'ios', p_original: t.originalTransactionId, p_status: type === 'REFUND' ? 'refunded' : 'revoked', p_period_end: new Date().toISOString(), p_auto_renew: false })
      else await db.rpc('store_refund_pack', { p_platform: 'ios', p_purchase_ref: `ios:${t.transactionId}` })
      break
    case 'REFUND_REVERSED':
      // Apple cofnęło zwrot: transakcja znów ważna.
      await db.from('store_revocations').delete().eq('platform', 'ios').eq('original_tx_id', t.originalTransactionId).eq('transaction_id', t.transactionId ?? '')
      if (isSub && owner) return json({ ok: true, result: await applyAppleTransaction(db, owner, t) })
      break
  }
  return json({ ok: true })
}))
