// Weryfikacja zakupu z aplikacji (subskrypcja albo pakiet BRD Coins) i zapis uprawnień.
import { admin, handler, json, userFrom } from '../_shared/common.ts'
import { appleTransaction, applyAppleTransaction, applyGooglePack, applyGoogleSubscription, SUB_PRODUCTS } from '../_shared/store.ts'

const MSG: Record<string, [number, string]> = {
  account_mismatch: [409, 'Ten zakup należy do innego konta BRD Studio'],
  subscription_owned_by_other_account: [409, 'Ta subskrypcja jest przypisana do innego konta BRD Studio'],
  purchase_owned_by_other_account: [409, 'Ten zakup został już przypisany do innego konta BRD Studio'],
  unknown_product: [400, 'Nieznany produkt'],
  google_not_configured: [503, 'Weryfikacja Google Play nie jest jeszcze skonfigurowana'],
  not_purchased: [402, 'Płatność nie została zakończona'],
  transaction_revoked: [409, 'Ten zakup został zwrócony lub cofnięty'],
  sandbox_limit: [409, 'Limit zakupów testowych na tym koncie został wyczerpany'],
}

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const user = await userFrom(req)
  if (!user) return json({ error: 'unauthorized', message: 'Zaloguj się ponownie' }, 401)
  const b = await req.json().catch(() => ({})) as Record<string, unknown>
  const db = admin()
  try {
    if (b.platform === 'ios' && typeof b.jws === 'string') {
      const t = await appleTransaction(b.jws).catch(() => { throw new Error('invalid_signature') })
      return json({ ok: true, result: await applyAppleTransaction(db, user.id, t) })
    }
    if (b.platform === 'android' && typeof b.purchaseToken === 'string' && typeof b.productId === 'string') {
      const result = SUB_PRODUCTS.has(b.productId)
        ? await applyGoogleSubscription(db, user.id, b.purchaseToken)
        : await applyGooglePack(db, user.id, b.productId, b.purchaseToken)
      return json({ ok: true, result })
    }
    return json({ error: 'invalid', message: 'Brak danych zakupu' }, 400)
  } catch (e) {
    const m = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e)
    if (m === 'invalid_signature') return json({ error: m, message: 'Nie udało się potwierdzić zakupu w App Store' }, 400)
    const code = Object.keys(MSG).find((k) => m.includes(k))
    if (code) return json({ error: code, message: MSG[code][1] }, MSG[code][0])
    throw e
  }
}))
