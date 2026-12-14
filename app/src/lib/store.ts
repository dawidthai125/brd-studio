// Zakupy w App Store i Google Play. Każdy zakup potwierdza serwer (funkcja store-verify),
// dopiero potem zamykamy transakcję w sklepie. Konto wiąże appAccountToken = id użytkownika.
import { Capacitor } from '@capacitor/core'
import { NativePurchases, PURCHASE_TYPE, type Transaction } from '@capgo/native-purchases'
import { supabase } from './supabase'

export const IOS = Capacitor.getPlatform() === 'ios'
export const NATIVE = Capacitor.isNativePlatform()
export const SUB_ID = IOS ? 'brd_studio_monthly' : 'brd_studio'
const ANDROID_BASE_PLAN = 'monthly' // identyfikator planu podstawowego w Google Play Console
const isSub = (id: string) => id === 'brd_studio_monthly' || id === 'brd_studio_yearly' || id === 'brd_studio'
// Plan roczny: iOS – osobny produkt w tej samej grupie; Android – plan bazowy „yearly” produktu brd_studio.
const YEARLY_IOS = 'brd_studio_yearly', ANDROID_YEARLY_PLAN = 'yearly'

async function userId(): Promise<string> {
  const { data } = await supabase!.auth.getUser()
  if (!data.user) throw new Error('Zaloguj się ponownie')
  return data.user.id
}

// Wysyła dowód zakupu na serwer; serwer sam potwierdza zakup w Google Play (acknowledge / consume).
async function verify(t: Transaction): Promise<void> {
  const body = IOS
    ? { platform: 'ios', jws: t.jwsRepresentation }
    : { platform: 'android', productId: t.productIdentifier, purchaseToken: t.purchaseToken }
  if (IOS ? !t.jwsRepresentation : !t.purchaseToken) throw new Error('Sklep nie zwrócił dowodu zakupu')
  const { data, error } = await supabase!.functions.invoke('store-verify', { body })
  if (error) {
    const ctx = (error as { context?: Response }).context
    const j = ctx ? await ctx.json().catch(() => null) : null
    throw new Error(j?.message ?? 'Nie udało się potwierdzić zakupu. Spróbuj „Przywróć zakupy”.')
  }
  if (!data?.ok) throw new Error('Nie udało się potwierdzić zakupu')
  if (IOS) await NativePurchases.finishTransaction({ transactionId: t.transactionId }).catch(() => undefined)
  // Zakup zwrócony lub cofnięty przez sklep: transakcja zamknięta, ale to nie jest udany zakup ani przywrócenie.
  if (data?.result?.revoked) throw new Error('Ten zakup został zwrócony lub cofnięty w sklepie')
}

let ready: Promise<void> | null = null
// Transakcje, które przyszły poza zakupem (odnowienie, zakup zatwierdzony później przez rodzica itp.).
export function initStore(onChange: () => void) {
  if (!NATIVE || !supabase) return
  ready ??= (async () => {
    if (IOS) await NativePurchases.configure({ autoFinishTransactions: false }).catch(() => undefined)
    await NativePurchases.addListener('transactionUpdated', (t) => { void verify(t).then(onChange).catch(() => undefined) })
  })()
}

// Android (Google Play Billing) rejects a user cancel with code USER_CANCELED and the
// generic message "Purchase is not purchased"; iOS rejects with "User cancelled".
function cancelled(e: unknown) {
  const err = e as { message?: string; code?: string | number }
  const code = String(err?.code ?? '').toLowerCase()
  if (code.includes('cancel')) return true
  const m = String(err?.message ?? e).toLowerCase()
  return m.includes('cancel') || m.includes('anulow')
}

export class PurchaseCancelled extends Error {}

export async function purchase(productId: string, plan: 'monthly' | 'yearly' = 'monthly'): Promise<void> {
  if (!NATIVE) throw new Error('Zakup działa w aplikacji BRD Studio na telefonie.')
  const sub = isSub(productId)
  if (sub && plan === 'yearly' && IOS) productId = YEARLY_IOS
  let t: Transaction
  try {
    t = await NativePurchases.purchaseProduct({
      productIdentifier: productId,
      productType: sub ? PURCHASE_TYPE.SUBS : PURCHASE_TYPE.INAPP,
      planIdentifier: sub && !IOS ? (plan === 'yearly' ? ANDROID_YEARLY_PLAN : ANDROID_BASE_PLAN) : undefined,
      appAccountToken: await userId(),
      isConsumable: !sub,
      autoAcknowledgePurchases: false,
    })
  } catch (e) {
    if (cancelled(e)) throw new PurchaseCancelled('Anulowano')
    throw new Error('Sklep odrzucił zakup. Spróbuj ponownie.')
  }
  await verify(t)
}

// Przywraca subskrypcję (np. nowy telefon) i dokańcza niepotwierdzone zakupy monet.
export async function restore(): Promise<number> {
  if (!NATIVE) throw new Error('Przywracanie działa w aplikacji na telefonie.')
  await NativePurchases.restorePurchases().catch(() => undefined)
  const found: Transaction[] = []
  for (const type of [PURCHASE_TYPE.SUBS, PURCHASE_TYPE.INAPP]) {
    const { purchases } = await NativePurchases.getPurchases({ productType: type }).catch(() => ({ purchases: [] as Transaction[] }))
    found.push(...purchases)
  }
  let ok = 0, lastErr: unknown = null
  for (const t of found) { try { await verify(t); ok++ } catch (e) { lastErr = e } }
  if (!ok && lastErr) throw lastErr
  return ok
}

export async function manageSubscription() {
  if (NATIVE) await NativePurchases.manageSubscriptions()
}

// Ceny w walucie sklepu (zł w Polsce); null, gdy sklep ich nie podał.
export async function storePrices(ids: string[]): Promise<Record<string, string>> {
  if (!NATIVE) return {}
  const out: Record<string, string> = {}
  for (const [type, list] of [[PURCHASE_TYPE.SUBS, ids.filter(isSub)], [PURCHASE_TYPE.INAPP, ids.filter((i) => !isSub(i))]] as const) {
    if (!list.length) continue
    const { products } = await NativePurchases.getProducts({ productIdentifiers: [...list], productType: type }).catch(() => ({ products: [] }))
    // Subskrypcja jest jedna; na Androidzie identifier to plan podstawowy, nie produkt.
    for (const p of products) out[type === PURCHASE_TYPE.SUBS ? SUB_ID : p.identifier] = p.priceString
  }
  return out
}
