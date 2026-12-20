// Jedno API dla ekranów. Na żywo: Supabase (RLS). Demo: localStorage + pliki w pamięci.
import { supabase, DEMO, fromThisServer } from './supabase'
export { BEAT_GEN } from './supabase'
import { synthDemoBeat } from './audio'
import { purchase, restore, IOS, SUB_ID } from './store'
import { nativeSignIn, appleAuthCode, APPLE_AVAILABLE, LoginCancelled } from './social'
import { deviceId } from './device'
import { Capacitor } from '@capacitor/core'
import { isLocal, localList, localSave, localUrl, localBlob, localDelete, localDeleteProject, localWipe, localPatch, localChoiceSave, localChoices, localDraftSave, localDrafts } from './local'
import { clearDrafts, syncDraft, type DraftFile } from './drafts'

export type AssetKind = 'beat' | 'take' | 'mix' | 'master'
export interface Project { id: string; title: string; bpm: number | null; musical_key: string | null; beat_asset_id: string | null; catalog_beat_id?: string | null; updated_at: string }
export interface Asset { id: string; project_id: string | null; kind: AssetKind; source: string; storage_path: string; duration_s: number | null; meta: Record<string, unknown>; created_at: string }
export type Plan = 'monthly' | 'yearly'
export interface Subscription { active: boolean; status: 'none' | 'trial' | 'active' | 'expired'; until: string | null; autoRenew?: boolean; plan?: Plan }
export interface LedgerRow { id: number | string; delta: number; reason: string; created_at: string }
export interface CoinPack { product_id: string; coins: number; price_pln: number }
export interface BeatRequest { prompt: string; style: string; bpm: number; minor: boolean; seconds: number; project_id?: string | null }
export type JobPhase = 'queued' | 'running' | 'done'

export class NotReadyError extends Error {}

// ---------- tryb demo ----------
const LS = 'brd-demo-v1'
interface DemoState { user: string | null; projects: Project[]; assets: Asset[]; balance: number; ledger: LedgerRow[]; sub: Subscription }
const blank: DemoState = { user: null, projects: [], assets: [], balance: 0, ledger: [], sub: { active: false, status: 'none', until: null } }
const blobs = new Map<string, Blob>()
function load(): DemoState { try { return { ...blank, ...JSON.parse(localStorage.getItem(LS) || '{}') } } catch { return { ...blank } } }
function save(s: DemoState) { localStorage.setItem(LS, JSON.stringify(s)) }
const uid = () => crypto.randomUUID()
const now = () => new Date().toISOString()
function demoCoins(s: DemoState, delta: number, reason: string) {
  if (s.balance + delta < 0) throw new Error('Za mało BRD Coins')
  s.balance += delta; s.ledger.unshift({ id: uid(), delta, reason, created_at: now() })
}

const listeners = new Set<() => void>()
export function onChange(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } }
export function changed() { listeners.forEach((f) => f()) }

// ---------- konto ----------
export async function currentUser(): Promise<{ id: string; email: string | null } | null> {
  if (DEMO) { const u = load().user; return u ? { id: 'demo', email: u } : null }
  let { data: s } = await supabase!.auth.getSession()
  if (!s.session) return null
  if (!fromThisServer(tokenIssuer(s.session.access_token))) {
    // Sesja z poprzedniego serwera: nowy serwer wyda token na podstawie refresh tokenu.
    const r = await supabase!.auth.refreshSession()
    if (r.error && isOffline(r.error)) { rememberUid(s.session.user.id); return { id: s.session.user.id, email: s.session.user.email ?? null } }
    if (!r.data.session) { await supabase!.auth.signOut({ scope: 'local' }); return null }
    s = { session: r.data.session }
  }
  const { data, error } = await supabase!.auth.getUser()
  if (data.user) { rememberUid(data.user.id); return { id: data.user.id, email: data.user.email ?? null } }
  // Bez internetu getUser() nie dojdzie do serwera – nie wylogowuj, zostań przy zapisanej sesji
  // (serwer i tak sprawdza token przy każdym zapytaniu).
  if (error && isOffline(error)) { rememberUid(s.session.user.id); return { id: s.session.user.id, email: s.session.user.email ?? null } }
  return null
}
function tokenIssuer(jwt: string): string | null {
  try { return JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).iss ?? null } catch { return null }
}
// Najniższa wspierana wersja (numer budowy) z tabeli app_versions – starsza wersja pokazuje ekran „Zaktualizuj”.
export async function updateRequired(platform: string, build: number): Promise<boolean> {
  // Bez sieci nie pytaj serwera: zapytanie ponawiało się 4 razy (1 + 2 + 4 s) i przez ~7 s był tylko ekran z logo (B4, T65).
  // Po powrocie sieci zdarzenie „online” i tak sprawdza bramkę ponownie.
  if (DEMO || !build || !navigator.onLine) return false
  const { data, error } = await supabase!.from('app_versions').select('min_build').eq('platform', platform).maybeSingle()
  return !error && !!data && build < (data.min_build as number)
}
export const isOffline = (e: unknown) => {
  const x = (e ?? {}) as { name?: string; message?: string }
  return !navigator.onLine || x.name === 'AuthRetryableFetchError' || /failed to fetch|network|load failed/i.test(x.message ?? '')
}
export class OfflineError extends Error { constructor() { super('Brak połączenia z internetem') } }

// ---------- dane z ostatniego połączenia (tryb bez internetu) ----------
// Bez sieci ekrany pokazują to, co serwer zwrócił ostatnio (projekty, konto, monety, katalog), zamiast pustego konta.
// Klucze per konto; czyszczone przy wylogowaniu i usunięciu konta.
const CACHE = 'brd-cache-v1:'
const LAST_UID = 'brd-cache-uid'
const rememberUid = (id: string) => { try { localStorage.setItem(LAST_UID, id) } catch { /* pełna pamięć */ } }
const cacheKey = (name: string) => { const u = localStorage.getItem(LAST_UID); return u ? `${CACHE}${u}:${name}` : null }
function cacheRead<T>(name: string): T | undefined {
  const k = cacheKey(name); const raw = k ? localStorage.getItem(k) : null
  if (!raw) return undefined
  try { return JSON.parse(raw) as T } catch { return undefined }
}
function cacheClear() {
  Object.keys(localStorage).filter((k) => k.startsWith(CACHE)).forEach((k) => localStorage.removeItem(k))
  localStorage.removeItem(LAST_UID)
}
async function cached<T>(name: string, fetch: () => Promise<T>, fallback?: T): Promise<T> {
  if (DEMO) return fetch()
  // Telefon wie, że nie ma sieci: kopia od razu, bez czekania ~7 s na limit czasu zapytania (B4).
  // Po powrocie sieci ekrany i tak odświeżają się same (zdarzenie „online”).
  if (!navigator.onLine) { const c = cacheRead<T>(name); if (c !== undefined) return c }
  try {
    const v = await fetch()
    const k = cacheKey(name); if (k) try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* pełna pamięć – bez kopii */ }
    return v
  } catch (e) {
    if (!isOffline(e)) throw e
    const c = cacheRead<T>(name); if (c !== undefined) return c
    if (fallback !== undefined) return fallback
    throw new OfflineError()
  }
}
export function onAuth(fn: () => void) {
  if (DEMO) return onChange(fn)
  // Wywołanie odroczone: supabase-js czeka na callback w trakcie odświeżania tokenu (TOKEN_REFRESHED), zanim zwolni
  // „odświeżanie w toku”. check() woła getSession/refreshSession, które czekały na to samo odświeżanie – zakleszczenie:
  // każde kolejne zapytanie (podpisany adres bitu, projekty) wisiało bez końca, bez błędu. Callback musi być synchroniczny.
  const { data } = supabase!.auth.onAuthStateChange(() => { setTimeout(fn, 0) })
  return () => data.subscription.unsubscribe()
}
// Zwraca true, gdy konto założono, ale trzeba jeszcze potwierdzić e-mail (brak sesji po rejestracji).
export async function signInEmail(email: string, password: string, register: boolean): Promise<boolean> {
  if (DEMO) { const s = load(); s.user = email; save(s); changed(); return false }
  const r = register ? await supabase!.auth.signUp({ email, password, options: { emailRedirectTo: CONFIRMED_URL } }) : await supabase!.auth.signInWithPassword({ email, password })
  if (r.error) throw r.error
  return register && !r.data.session
}
// Link potwierdzający z maila prowadzi na stronę „E-mail potwierdzony” (też Site URL w Supabase Auth).
const CONFIRMED_URL = 'https://brd.tajskiprojects.pl/konto-potwierdzone'
export async function resendConfirmation(email: string) {
  if (DEMO) return
  const { error } = await supabase!.auth.resend({ type: 'signup', email, options: { emailRedirectTo: CONFIRMED_URL } })
  if (error) throw error
}
export async function signInProvider(provider: 'apple' | 'google') {
  if (DEMO) { const s = load(); s.user = provider === 'apple' ? 'Apple ID' : 'Google'; save(s); changed(); return }
  await nativeSignIn(supabase!, provider)
}
// Reset hasła kodem z maila (bez linku – link otwierałby przeglądarkę, nie aplikację).
export async function sendPasswordReset(email: string) {
  if (DEMO) return
  const { error } = await supabase!.auth.resetPasswordForEmail(email.trim())
  if (error) throw error
}
export async function setNewPassword(email: string, code: string, password: string) {
  if (DEMO) return
  const v = await supabase!.auth.verifyOtp({ email: email.trim(), token: code.replace(/\s/g, ''), type: 'recovery' })
  if (v.error) throw v.error
  const u = await supabase!.auth.updateUser({ password })
  if (u.error) throw u.error
}
export async function signOut() {
  if (DEMO) { const s = load(); s.user = null; save(s); changed(); return }
  // tylko to urządzenie: domyślny zakres wylogowałby konto także na innych telefonach
  await supabase!.auth.signOut({ scope: 'local' })
  cacheClear()
}
export async function deleteAccount() {
  if (DEMO) { localStorage.removeItem(LS); blobs.clear(); changed(); return }
  // Konto z logowaniem przez Apple: przed usunięciem prosimy Apple o potwierdzenie, a serwer odłącza aplikację od Apple ID.
  const { data: u } = await supabase!.auth.getUser()
  let apple_code: string | undefined
  if (APPLE_AVAILABLE && u.user?.identities?.some((i) => i.provider === 'apple')) {
    try { apple_code = await appleAuthCode() }
    catch (e) { if (e instanceof LoginCancelled) throw new Error('Potwierdź przez Apple, żeby usunąć konto.'); throw e }
  }
  const { data, error } = await supabase!.functions.invoke('account-delete', { body: { confirm: 'USUŃ', apple_code } })
  if (error || !data?.ok) throw new Error('Nie udało się usunąć konta. Spróbuj ponownie.')
  const me = await currentUser(); if (me) await localWipe(me.id).catch(() => {})
  // Komunikat pokaże ekran startowy (po wylogowaniu Konto znika razem z powiadomieniami).
  // Tylko tutaj – zwykłe „Wyloguj” nie może mówić, że konto usunięto.
  sessionStorage.setItem('brd-konto-usuniete', '1')
  cacheClear(); clearDrafts()
  await supabase!.auth.signOut()
}
export async function startDemo() { const s = load(); s.user = 'demo@brd.studio'; save(s); changed() }

// ---------- subskrypcja i monety ----------
export async function getSubscription(): Promise<Subscription> {
  if (DEMO) return load().sub
  // Bez sieci: ostatni znany stan subskrypcji (ważność i tak liczona od daty „until”); bez kopii – ekran „Brak internetu”.
  return toSub(await cached('sub', async () => {
    const { data, error } = await supabase!.from('subscriptions').select('status, trial_ends_at, current_period_end, auto_renew, plan').order('updated_at', { ascending: false }).limit(1)
    if (error && isOffline(error)) throw error
    // Chwilowy błąd serwera to nie „brak subskrypcji” – paywall wyrzuciłby z projektu w trakcie pracy.
    if (error) return cacheRead<SubRow>('sub') ?? null
    return (data?.[0] as SubRow) ?? null
  }))
}
type SubRow = { status: string; trial_ends_at: string | null; current_period_end: string | null; auto_renew: boolean | null; plan: string | null } | null
function toSub(r: SubRow): Subscription {
  if (!r) return { active: false, status: 'none', until: null }
  const until = r.current_period_end ?? r.trial_ends_at
  const active = ['trial', 'active', 'grace'].includes(r.status) && !!until && new Date(until) > new Date()
  return { active, status: r.status === 'trial' ? 'trial' : active ? 'active' : 'expired', until, autoRenew: r.auto_renew !== false, plan: r.plan === 'yearly' ? 'yearly' : 'monthly' }
}
// ---------- darmowy utwór bez karty: jeden na osobę i telefon ----------
// Pilnuje serwer (free_start, polityki plików i wyzwalacze). Aplikacja tylko pokazuje wynik; eksport i master wymagają subskrypcji.
export interface FreeStatus { enabled: boolean; used: boolean; projectId: string | null }
const FREE_OFF: FreeStatus = { enabled: false, used: false, projectId: null }
const demoFreeKey = 'brd-demo-free-v1' // zostaje po usunięciu konta demo, tak jak na serwerze
export async function getFreeStatus(): Promise<FreeStatus> {
  if (DEMO) {
    const s = load(), id = localStorage.getItem(demoFreeKey)
    return { enabled: s.sub.status === 'none', used: !!id, projectId: s.projects.some((p) => p.id === id) ? id : null }
  }
  if (!Capacitor.isNativePlatform()) return FREE_OFF
  return cached('free', async () => {
    const { data, error } = await supabase!.rpc('free_status')
    if (error && isOffline(error)) throw error
    if (error) return cacheRead<FreeStatus>('free') ?? FREE_OFF
    const d = data as { enabled: boolean; used: boolean; project_id: string | null }
    return { enabled: !!d.enabled, used: !!d.used, projectId: d.project_id ?? null }
  })
}
export async function startFreeSong(beat: Asset, title: string): Promise<Project> {
  if (DEMO) {
    const st = await getFreeStatus()
    if (st.projectId) return (await getProject(st.projectId))!
    if (!st.enabled || st.used) throw new Error(SLOT_ERR.free_used)
    const p = await createProject(title); localStorage.setItem(demoFreeKey, p.id); await setProjectBeat(p.id, beat)
    return (await getProject(p.id))!
  }
  const { data, error } = await supabase!.rpc('free_start', { p_beat: beat.id, p_title: title, p_device: await deviceId() })
  if (error) throw new Error(/no_subscription/.test(error.message) ? 'Darmowy utwór nie jest teraz dostępny. Zobacz plan BRD Studio.' : limitError(error) ?? (isOffline(error) ? 'Brak połączenia z internetem.' : errMsg(error)))
  changed(); return data as Project
}
// Krótki podgląd bitu z katalogu (ok. 30 s): tyle serwer wydaje bez subskrypcji.
export async function beatPreviewUrl(a: Asset): Promise<string | null> {
  if (DEMO || !isCatalog(a)) return assetUrl(a)
  const { data, error } = await supabase!.storage.from('catalog').createSignedUrl('preview/' + a.storage_path.slice('catalog:'.length), 3600)
  if (error) throw error
  return data?.signedUrl ?? null
}
// Eksport, master i kopia: pytamy serwer za każdym razem. Bez sieci przechodzi tylko konto, które ostatnio miało ważną subskrypcję.
export async function canExport(): Promise<'ok' | 'free' | 'offline'> {
  if (DEMO) return load().sub.active ? 'ok' : 'free'
  if (navigator.onLine) {
    const { data, error } = await supabase!.rpc('my_subscription_active')
    if (!error) return data === true ? 'ok' : 'free'
  }
  return toSub(cacheRead<SubRow>('sub') ?? null).active ? 'ok' : 'offline'
}

// Plan roczny: widoczny dopiero, gdy Dawid go włączy (app_config store.yearly_enabled) i produkt jest w sklepach.
export interface PlanOffer { yearlyEnabled: boolean; yearlyPrice: number; monthlyPrice: number }
export async function getPlanOffer(): Promise<PlanOffer> {
  const base = { yearlyEnabled: false, yearlyPrice: 439.99, monthlyPrice: 39.99 }
  if (DEMO) return { ...base, yearlyEnabled: localStorage.getItem('brd-demo-yearly') === 'on' }
  const { data } = await supabase!.from('app_config').select('value').eq('key', 'store').maybeSingle()
  const v = (data?.value ?? {}) as { yearly_enabled?: boolean; yearly_price_pln?: number }
  return { ...base, yearlyEnabled: !!v.yearly_enabled, yearlyPrice: v.yearly_price_pln ?? base.yearlyPrice }
}
export async function startTrial(plan: Plan = 'monthly') {
  if (!DEMO) { await purchase(SUB_ID, plan); changed(); return }
  const s = load(); s.sub = { active: true, status: 'trial', until: new Date(Date.now() + 3 * 864e5).toISOString(), plan }; save(s); changed()
}
export async function demoFirstPayment() {
  const s = load(); const yearly = s.sub.plan === 'yearly'
  s.sub = { active: true, status: 'active', until: new Date(Date.now() + (yearly ? 365 : 30) * 864e5).toISOString(), plan: s.sub.plan ?? 'monthly' }
  demoCoins(s, yearly ? 10 : 5, 'subscription_grant'); save(s); changed()
}
export async function getBalance(): Promise<number> {
  if (DEMO) return load().balance
  // coins_sync dopisuje należne miesięczne monety planu rocznego
  return cached('balance', async () => {
    const { data, error } = await supabase!.rpc('coins_sync')
    if (!error && data) return Number((data as { balance?: number }).balance ?? 0)
    const { data: w, error: e2 } = await supabase!.from('wallets').select('balance').maybeSingle()
    if (e2 && isOffline(e2)) throw e2
    return Number(w?.balance ?? 0)
  })
}
const demoMult = () => (load().sub.status === 'active' && load().sub.plan === 'yearly' ? 2 : 1)
export async function getLedger(): Promise<LedgerRow[]> {
  if (DEMO) return load().ledger.slice(0, 30)
  return cached('ledger', async () => {
    const { data, error } = await supabase!.from('coin_ledger').select('id, delta, reason, created_at').order('created_at', { ascending: false }).limit(30)
    if (error && isOffline(error)) throw error
    return data ?? []
  }, [])
}
export async function getPacks(): Promise<CoinPack[]> {
  const fallback = [{ product_id: 'brd_coins_10', coins: 10, price_pln: 14.99 }, { product_id: 'brd_coins_50', coins: 50, price_pln: 39.99 }]
  if (DEMO) return fallback
  const { data } = await supabase!.from('coin_products').select('product_id, coins, price_pln, platform').eq('platform', IOS ? 'ios' : 'android').order('coins')
  return data?.length ? data.map((d) => ({ product_id: d.product_id, coins: d.coins, price_pln: Number(d.price_pln) })) : fallback
}
export async function restorePurchases(): Promise<number> {
  if (DEMO) return 0
  const n = await restore(); changed(); return n
}
export async function buyPack(p: CoinPack) {
  if (!DEMO) { await purchase(p.product_id); changed(); return }
  const s = load(); if (!s.sub.active) throw new Error('Pakiety są dla osób z aktywną subskrypcją')
  demoCoins(s, p.coins, 'purchase'); save(s); changed()
}

// ---------- projekty ----------
export async function listProjects(): Promise<Project[]> {
  if (DEMO) return load().projects.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  return cached('projects', async () => {
    const { data, error } = await supabase!.from('projects').select('*').order('updated_at', { ascending: false })
    if (error) throw error
    return data as Project[]
  })
}
export async function getProject(id: string): Promise<Project | null> {
  if (DEMO) return load().projects.find((p) => p.id === id) ?? null
  const fromCache = () => cacheRead<Project>(`project:${id}`) ?? cacheRead<Project[]>('projects')?.find((x) => x.id === id)
  if (!navigator.onLine) { const p = fromCache(); if (p) return p } // B4: bez czekania na limit czasu
  let res: { data: Project | null; error: unknown }
  try { res = await supabase!.from('projects').select('*').eq('id', id).maybeSingle() } catch (e) { res = { data: null, error: e } }
  if (res.error) {
    // Każdy błąd (brak sieci, przekroczony czas, błąd serwera) to nie „brak projektu”:
    // projekt z ostatniego połączenia, a bez kopii błąd – ekran zostaje przy poprzednich danych (B6).
    const p = fromCache()
    if (p) return p
    throw isOffline(res.error) ? new OfflineError() : res.error
  }
  const k = cacheKey(`project:${id}`)
  if (k) try { if (res.data) localStorage.setItem(k, JSON.stringify(res.data)); else localStorage.removeItem(k) } catch { /* pełna pamięć */ }
  return res.data
}
export async function createProject(title: string): Promise<Project> {
  if (DEMO) {
    const s = load(); const p: Project = { id: uid(), title, bpm: null, musical_key: null, beat_asset_id: null, updated_at: now() }
    s.projects.push(p); save(s); changed(); return p
  }
  const { data, error } = await supabase!.from('projects').insert({ title }).select().single()
  if (error) throw error
  changed(); return data
}
export async function updateProject(id: string, patch: Partial<Project>) {
  if (DEMO) { const s = load(); const p = s.projects.find((x) => x.id === id); if (p) Object.assign(p, patch, { updated_at: now() }); save(s); changed(); return }
  const { error } = await supabase!.from('projects').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)
  if (error) throw error
  changed()
}
// Nagrania, miksy i mastery są w telefonie – serwer nie wie o zmianie, więc „X min temu” na liście pokazywało czas utworzenia projektu.
function touchProject(id: string | null) {
  if (DEMO || !id) return
  void supabase!.from('projects').update({ updated_at: new Date().toISOString() }).eq('id', id).then(() => changed(), () => {})
}
// Bit projektu: z katalogu (catalog_beat_id) albo własny (beat_asset_id) – zawsze jeden z nich.
export async function setProjectBeat(projectId: string, a: Asset) {
  const cat = isCatalog(a)
  await updateProject(projectId, { beat_asset_id: cat ? null : a.id, catalog_beat_id: cat ? a.id : null, bpm: (a.meta.bpm as number) ?? null, musical_key: (a.meta.key as string) ?? null })
}
export async function deleteProject(id: string) {
  if (DEMO) { const s = load(); s.projects = s.projects.filter((p) => p.id !== id); s.assets = s.assets.filter((a) => a.project_id !== id); save(s); changed(); return }
  const { error } = await supabase!.from('projects').delete().eq('id', id)
  if (error) throw error
  const me = await currentUser(); if (me) await localDeleteProject(me.id, id).catch(() => {})
  changed()
}

// ---------- pliki audio ----------
// Sesje (podejścia, miksy, mastery) są w telefonie; na serwerze tylko bity i kopie masterów w chmurze.
const LOCAL_KINDS: AssetKind[] = ['take', 'mix', 'master']
const myId = async () => (DEMO ? 'demo' : (await currentUser())?.id ?? null)

export async function listAssets(filter: { projectId?: string; kind?: AssetKind }): Promise<Asset[]> {
  const me = await myId()
  const local = me && (!filter.kind || LOCAL_KINDS.includes(filter.kind)) ? await localList(me, filter).catch(() => []) : []
  const server = await listServerAssets(filter)
  // kopia w chmurze jest pokazywana przy swoim pliku z telefonu, nie osobno
  const copies = new Map(server.filter((a) => a.meta.cloud_of).map((a) => [String(a.meta.cloud_of), a]))
  const localIds = new Set(local.map((a) => a.id))
  const merged = [
    ...local.map((a) => (copies.has(a.id) ? { ...a, meta: { ...a.meta, cloud_id: copies.get(a.id)!.id } } : a)),
    ...server.filter((a) => !(a.meta.cloud_of && localIds.has(String(a.meta.cloud_of)))).map((a) => (a.kind === 'master' ? { ...a, meta: { ...a.meta, cloud: true } } : a)),
  ]
  return merged.sort((a, b) => b.created_at.localeCompare(a.created_at))
}
async function listServerAssets(filter: { projectId?: string; kind?: AssetKind }): Promise<Asset[]> {
  if (DEMO) {
    return load().assets
      .filter((a) => (!filter.projectId || a.project_id === filter.projectId) && (!filter.kind || a.kind === filter.kind))
      .filter((a) => blobs.has(a.storage_path) || a.meta.demo)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
  }
  // bez sieci i bez kopii: pusta lista z serwera, żeby nagrania z telefonu dalej były widoczne
  return cached(`assets:${filter.projectId ?? ''}:${filter.kind ?? ''}`, async () => {
    let q = supabase!.from('assets').select('*').order('created_at', { ascending: false })
    if (filter.projectId) q = q.eq('project_id', filter.projectId)
    if (filter.kind) q = q.eq('kind', filter.kind)
    const { data, error } = await q
    if (error) throw error
    return data as Asset[]
  }, [])
}
export async function uploadAsset(blob: Blob, kind: AssetKind, projectId: string | null, meta: Record<string, unknown>, source: 'upload' | 'record' | 'render' = 'upload'): Promise<Asset> {
  const ext = ({ "audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/flac": "flac", "audio/ogg": "ogg" } as Record<string, string>)[blob.type] ?? (blob.type.includes("wav") ? "wav" : blob.type.includes("mp4") ? "m4a" : blob.type.includes("mpeg") ? "mp3" : "webm")
  if (LOCAL_KINDS.includes(kind)) {
    const me = await myId(); if (!me) throw new Error('Zaloguj się ponownie')
    const a = await localSave(me, blob, kind, projectId, meta, source, ext); changed(); touchProject(projectId); return a
  }
  return uploadServer(blob, kind, projectId, meta, source, ext)
}
async function uploadServer(blob: Blob, kind: AssetKind, projectId: string | null, meta: Record<string, unknown>, source: string, ext: string): Promise<Asset> {
  if (DEMO) {
    const a: Asset = { id: uid(), project_id: projectId, kind, source, storage_path: `demo/${uid()}.${ext}`, duration_s: (meta.duration as number) ?? null, meta, created_at: now() }
    blobs.set(a.storage_path, blob); const s = load(); s.assets.push(a); save(s); changed(); return a
  }
  const user = await currentUser()
  const path = `${user!.id}/${kind}/${uid()}.${ext}`
  const up = await supabase!.storage.from('audio').upload(path, blob, { contentType: blob.type || 'application/octet-stream' })
  if (up.error) throw up.error
  const { data, error } = await supabase!.from('assets')
    .insert({ project_id: projectId, kind, source, storage_path: path, duration_s: (meta.duration as number) ?? null, meta }).select().single()
  // np. limit masterów w projekcie: nie zostawiaj osieroconego pliku w chmurze
  if (error) { await supabase!.storage.from('audio').remove([path]).catch(() => {}); throw error }
  changed(); return data
}
// ---------- katalog bitów BRD Studio (w cenie subskrypcji) ----------
// Bity z katalogu mają kształt Asset (source 'catalog'), żeby ekrany obsługiwały je jak własne.
const DEMO_CATALOG: [string, string, number, string, boolean][] = [
  ['Kaseta', 'Boom bap', 90, 'A-moll', true], ['Beton', 'Drill', 140, 'C#-dur', false], ['Dym', 'Trap', 140, 'F-moll', true],
]
export async function listCatalog(): Promise<Asset[]> {
  if (DEMO) {
    return DEMO_CATALOG.map(([name, style, bpm, key, minor], i) => ({ id: `demo-cat-${i}`, project_id: null, kind: 'beat', source: 'catalog',
      storage_path: `catalog:demo/${i}`, duration_s: 32, meta: { name, style, bpm, key, minor, demo: true }, created_at: now() }))
  }
  const data = await cached('catalog', async () => {
    const { data, error } = await supabase!.from('catalog_beats').select('*').order('sort')
    if (error) throw error
    return data
  })
  return data.map((c) => ({ id: c.id, project_id: null, kind: 'beat' as const, source: 'catalog', storage_path: 'catalog:' + c.storage_path,
    duration_s: c.duration_s == null ? null : Number(c.duration_s), meta: { name: c.title, style: c.style, bpm: c.bpm == null ? null : Number(c.bpm), key: c.musical_key, provider: c.provider }, created_at: c.created_at }))
}
export const isCatalog = (a: Asset) => a.source === 'catalog'

export async function assetUrl(a: Asset): Promise<string | null> {
  if (isLocal(a)) return localUrl(a)
  if (isCatalog(a)) {
    if (DEMO) {
      if (!blobs.has(a.storage_path)) blobs.set(a.storage_path, await synthDemoBeat(Number(a.meta.bpm), !!a.meta.minor))
      return URL.createObjectURL(blobs.get(a.storage_path)!)
    }
    const { data, error } = await supabase!.storage.from('catalog').createSignedUrl(a.storage_path.slice('catalog:'.length), 3600)
    if (error) throw error
    return data?.signedUrl ?? null
  }
  if (DEMO) { const b = blobs.get(a.storage_path); return b ? URL.createObjectURL(b) : null }
  const { data, error } = await supabase!.storage.from('audio').createSignedUrl(a.storage_path, 3600)
  if (error) throw error
  return data?.signedUrl ?? null
}
export async function deleteAsset(a: Asset) {
  if (isCatalog(a)) throw new Error('Bitów z katalogu nie można usuwać')
  if (isLocal(a)) {
    const me = await myId(); if (!me) return
    if (a.meta.cloud_id) await deleteServerAsset({ ...a, id: String(a.meta.cloud_id), storage_path: '' }, true).catch(() => {})
    await localDelete(me, a); changed(); return
  }
  await deleteServerAsset(a)
}
// Gwiazdka (podejście bazowe ścieżki) zapisana od razu w pliku; błąd zapisu nie przeszkadza w pracy (zostaje localStorage).
// Id konta z pamięci telefonu (currentUser() je potwierdza, wylogowanie czyści): pytanie serwera przez getUser() opóźniało zapis
// o 0,1–1 s i zamknięcie aplikacji w tym czasie gubiło wybór.
export async function saveTakeChoice(projectId: string, track: string, takeId: string) {
  try { const me = localStorage.getItem(LAST_UID) ?? await myId(); if (me) await localChoiceSave(me, projectId, track, takeId) } catch { /* zostaje localStorage */ }
}
export async function getTakeChoices(projectId: string): Promise<Record<string, string>> {
  try { const me = await myId(); return me ? await localChoices(me, projectId) : {} } catch { return {} }
}
// Zmiana opisu nagrania w telefonie (np. dogrywka włączona/wyłączona w miksie).
export async function updateAssetMeta(a: Asset, meta: Record<string, unknown>) {
  if (!isLocal(a)) return
  const me = await myId(); if (!me) return
  await localPatch(me, a.id, meta); changed()
}
async function deleteServerAsset(a: Asset, lookupPath = false) {
  if (DEMO) { const s = load(); s.assets = s.assets.filter((x) => x.id !== a.id); save(s); blobs.delete(a.storage_path); changed(); return }
  let path = a.storage_path
  if (lookupPath) path = (await supabase!.from('assets').select('storage_path').eq('id', a.id).maybeSingle()).data?.storage_path ?? ''
  if (path) await supabase!.storage.from('audio').remove([path])
  const { error } = await supabase!.from('assets').delete().eq('id', a.id)
  if (error) throw error
  changed()
}

// ---------- kopie w chmurze: 5 projektów na konto, kolejny projekt = 1 BRD Coin ----------
export interface CloudLimits { projects: number; used: string[]; slotCost: number }
export async function getCloudLimits(): Promise<CloudLimits> {
  if (DEMO) {
    const used = [...new Set(load().assets.filter((a) => a.kind === 'master' && a.meta.cloud_of && blobs.has(a.storage_path)).map((a) => a.project_id!))]
    return { projects: 5 * demoMult() + Number(localStorage.getItem('brd-demo-cloud-extra') || 0), used, slotCost: 1 }
  }
  const [lim, used] = await Promise.all([
    supabase!.rpc('my_limits', {}),
    supabase!.from('assets').select('project_id').eq('kind', 'master').not('project_id', 'is', null),
  ])
  const c = (lim.data as { cloud_projects?: number; slot_cost?: number }) ?? {}
  return { projects: c.cloud_projects ?? 5, used: [...new Set((used.data ?? []).map((r) => r.project_id as string))], slotCost: c.slot_cost ?? 1 }
}
export async function buyCloudProjectSlot(): Promise<void> {
  if (DEMO) {
    const s = load(); if (!s.sub.active) throw new Error(SLOT_ERR.no_subscription)
    if (s.balance < 1) throw new Error(SLOT_ERR.insufficient_coins)
    demoCoins(s, -1, 'project_slot'); save(s)
    localStorage.setItem('brd-demo-cloud-extra', String(Number(localStorage.getItem('brd-demo-cloud-extra') || 0) + 1)); changed(); return
  }
  const { error } = await supabase!.rpc('buy_account_slot', { p_kind: 'cloud_projects', p_ref: uid() })
  if (error) throw new Error(limitError(error) ?? 'Nie udało się dokupić miejsca. Spróbuj ponownie.')
  changed()
}
// Kopia mastera z telefonu w chmurze (zostaje po usunięciu aplikacji, widać ją na innym telefonie).
export async function cloudCopy(a: Asset): Promise<void> {
  if (!isLocal(a) || a.meta.cloud_id) return
  const me = await myId(); if (!me) throw new Error('Zaloguj się ponownie')
  const lim = await getCloudLimits()
  if (a.project_id && !lim.used.includes(a.project_id) && lim.used.length >= lim.projects) throw new Error(SLOT_ERR.limit_cloud_projects)
  const blob = await localBlob(a)
  const type = String(a.meta.mime || blob.type || 'audio/wav')
  const { local: _l, mime: _m, ...meta } = a.meta
  try {
    const copy = await uploadServer(new Blob([blob], { type }), 'master', a.project_id, { ...meta, cloud_of: a.id }, 'render', type.includes('wav') ? 'wav' : 'mp3')
    await localPatch(me, a.id, { cloud_id: copy.id })
  } catch (e) { throw new Error(limitError(e) ?? errMsg(e)) }
  changed()
}

// ---------- notatnik z tekstem utworu i limity miejsc w projekcie ----------
// W projekcie: 5 arkuszy tekstu i 5 zapisanych masterów; każde kolejne miejsce = 1 BRD Coin, tylko dla tego projektu.
// Limity pilnuje serwer (wyzwalacze w bazie), aplikacja tylko je pokazuje.
export interface Note { id: string; project_id: string; title: string; body: string; created_at: string; updated_at: string }
export type SlotKind = 'notes' | 'masters'
export interface ProjectLimits { notes: number; masters: number; slotCost: number; noteChars: number; tracks: number; plan: Plan }
export const NOTE_CHARS = 6000
const BASE_LIMITS = { notes: 5, masters: 5, slot_cost: 1, note_chars: NOTE_CHARS }
const demoNotesKey = 'brd-demo-notes-v1'
const demoSlotsKey = 'brd-demo-slots-v1'
const demoNotes = (): Note[] => { try { return JSON.parse(localStorage.getItem(demoNotesKey) || '[]') } catch { return [] } }
const demoSlots = (): Record<string, { notes: number; masters: number }> => { try { return JSON.parse(localStorage.getItem(demoSlotsKey) || '{}') } catch { return {} } }

export async function getProjectLimits(projectId: string): Promise<ProjectLimits> {
  if (DEMO) {
    const x = demoSlots()[projectId] ?? { notes: 0, masters: 0 }
    const m = demoMult()
    return { notes: BASE_LIMITS.notes * m + x.notes, masters: BASE_LIMITS.masters * m + x.masters, slotCost: 1, noteChars: NOTE_CHARS, tracks: 4 * m + demoExtraTracks(), plan: m > 1 ? 'yearly' : 'monthly' }
  }
  // limity liczy serwer (plan roczny = ×2, dokupione miejsca)
  const { data, error } = await supabase!.rpc('my_limits', { p_project: projectId })
  if (error) throw error
  const c = data as { notes: number; masters: number; slot_cost: number; tracks: number; plan: Plan }
  return { notes: c.notes, masters: c.masters, slotCost: c.slot_cost, noteChars: NOTE_CHARS, tracks: c.tracks, plan: c.plan }
}
const SLOT_ERR: Record<string, string> = {
  insufficient_coins: 'Za mało BRD Coins. Dokup monety w zakładce Konto.',
  no_subscription: 'Dokupowanie miejsc wymaga aktywnej subskrypcji.',
  max_slots: 'W tym projekcie dokupiono już maksymalną liczbę miejsc.',
  limit_notes: 'W tym projekcie nie ma już miejsca na kolejny arkusz. Dokup miejsce za 1 BRD Coin albo usuń stary arkusz.',
  limit_masters: 'W tym projekcie nie ma już miejsca na kolejny master. Dokup miejsce za 1 BRD Coin albo usuń stary master.',
  limit_tracks: 'W tym projekcie nie ma już miejsca na kolejną ścieżkę. Dokup ścieżkę za 1 BRD Coin (działa we wszystkich projektach) albo usuń nieużywaną.',
  limit_masters_week: 'W tym tygodniu zrobiłeś już wszystkie mastery na koncie. Dokup 1 master za 1 BRD Coin albo poczekaj na odnowienie limitu.',
  limit_trial_projects: 'W okresie próbnym miks i master możesz zrobić w 2 projektach. Pełny dostęp masz po pierwszej płatności.',
  free_used_device: 'Na tym telefonie powstał już darmowy utwór. Kolejne zrobisz w planie BRD Studio – pierwsze 3 dni są bez opłat.',
  free_used: 'Darmowy utwór jest już wykorzystany. Kolejne zrobisz w planie BRD Studio – pierwsze 3 dni są bez opłat.',
  free_beat_locked: 'W darmowym utworze bitu nie da się zmienić.',
  bad_device: 'Nie udało się rozpoznać telefonu. Uruchom aplikację ponownie.',
  no_beat: 'Ten bit nie jest już dostępny. Wybierz inny.',
  no_resets_left: 'Limit okresu próbnego można odnowić tylko raz.',
  limit_cloud_projects: 'Kopie w chmurze masz już w maksymalnej liczbie projektów. Dokup miejsce na kolejny projekt za 1 BRD Coin albo usuń kopie z innego projektu.',
}
export const limitError = (e: unknown): string | null => {
  const m = (e as { message?: string })?.message ?? ''
  const k = Object.keys(SLOT_ERR).find((x) => m.includes(x))
  return k ? SLOT_ERR[k] : null
}
export async function buyProjectSlot(projectId: string, kind: SlotKind): Promise<ProjectLimits> {
  if (DEMO) {
    const s = load(); if (!s.sub.active) throw new Error(SLOT_ERR.no_subscription)
    if (s.balance < 1) throw new Error(SLOT_ERR.insufficient_coins)
    demoCoins(s, -1, 'project_slot'); save(s)
    const all = demoSlots(); const x = all[projectId] ?? { notes: 0, masters: 0 }; x[kind]++; all[projectId] = x
    localStorage.setItem(demoSlotsKey, JSON.stringify(all)); changed()
    return getProjectLimits(projectId)
  }
  const { error } = await supabase!.rpc('buy_project_slot', { p_project: projectId, p_kind: kind, p_ref: uid() })
  if (error) throw new Error(limitError(error) ?? 'Nie udało się dokupić miejsca. Spróbuj ponownie.')
  changed()
  return getProjectLimits(projectId)
}

export async function listNotes(projectId: string): Promise<Note[]> {
  if (DEMO) return demoNotes().filter((n) => n.project_id === projectId).sort((a, b) => a.created_at.localeCompare(b.created_at))
  return cached(`notes:${projectId}`, async () => {
    const { data, error } = await supabase!.from('project_notes').select('id, project_id, title, body, created_at, updated_at').eq('project_id', projectId).order('created_at')
    if (error) throw error
    return data as Note[]
  })
}
export async function createNote(projectId: string, title: string): Promise<Note> {
  if (DEMO) {
    const all = demoNotes(); const lim = await getProjectLimits(projectId)
    if (all.filter((n) => n.project_id === projectId).length >= lim.notes) throw new Error(SLOT_ERR.limit_notes)
    const n: Note = { id: uid(), project_id: projectId, title, body: '', created_at: now(), updated_at: now() }
    all.push(n); localStorage.setItem(demoNotesKey, JSON.stringify(all)); return n
  }
  const { data, error } = await supabase!.from('project_notes').insert({ project_id: projectId, title }).select('id, project_id, title, body, created_at, updated_at').single()
  if (error) throw new Error(limitError(error) ?? errMsg(error))
  return data
}
// Zapis tekstu bez odświeżania ekranów (pisanie nie może przeładowywać notatnika).
export async function saveNote(id: string, patch: { title?: string; body?: string }) {
  const p = { ...patch, ...(patch.body != null ? { body: patch.body.slice(0, NOTE_CHARS) } : {}), ...(patch.title != null ? { title: patch.title.slice(0, 60) } : {}) }
  if (DEMO) { const all = demoNotes(); const n = all.find((x) => x.id === id); if (n) Object.assign(n, p, { updated_at: now() }); localStorage.setItem(demoNotesKey, JSON.stringify(all)); return }
  const { error } = await supabase!.from('project_notes').update(p).eq('id', id)
  if (error) throw error
  // kopia na czas bez internetu też dostaje nową treść (inaczej bez sieci wracał tekst sprzed zmian)
  const pre = cacheKey('notes:')
  if (pre) for (const k of Object.keys(localStorage).filter((x) => x.startsWith(pre))) {
    try { const l = JSON.parse(localStorage.getItem(k)!) as Note[]; if (l.some((n) => n.id === id)) localStorage.setItem(k, JSON.stringify(l.map((n) => (n.id === id ? { ...n, ...p } : n)))) } catch { /* bez kopii */ }
  }
}
// Szkic także w pliku: localStorage trafia na dysk po ok. 1 s i zamknięcie aplikacji zaraz po pisaniu gubiło tekst.
export async function saveDraftFile(projectId: string, id: string, d: DraftFile) {
  try { const me = DEMO ? 'demo' : localStorage.getItem(LAST_UID) ?? await myId(); if (me) await localDraftSave(me, projectId, id, d) } catch { /* zostaje localStorage */ }
}
// Raz na uruchomienie aplikacji, przed pokazaniem arkuszy: później localStorage w tej samej sesji jest zawsze aktualny.
const draftsSynced = new Map<string, Promise<void>>()
export async function syncDraftFiles(projectId: string) {
  const me = DEMO ? 'demo' : localStorage.getItem(LAST_UID) ?? await myId().catch(() => null); if (!me) return
  const key = `${me}/${projectId}`
  let p = draftsSynced.get(key)
  if (!p) { p = localDrafts(me, projectId).then((m) => m.forEach((d, id) => syncDraft(id, d)), () => {}); draftsSynced.set(key, p) }
  await p
}
// Aktualna treść na serwerze (bez kopii z telefonu); null = arkusza już nie ma.
export async function noteBody(id: string): Promise<string | null> {
  if (DEMO) return demoNotes().find((n) => n.id === id)?.body ?? null
  const { data, error } = await supabase!.from('project_notes').select('body').eq('id', id).maybeSingle()
  if (error) throw error
  return data ? String(data.body ?? '') : null
}
export async function deleteNote(id: string) {
  if (DEMO) { localStorage.setItem(demoNotesKey, JSON.stringify(demoNotes().filter((n) => n.id !== id))); return }
  const { error } = await supabase!.from('project_notes').delete().eq('id', id)
  if (error) throw error
}
const errMsg = (e: unknown) => (e as { message?: string })?.message || 'Coś poszło nie tak'

// ---------- zadania serwera (generowanie bitu, mastering) ----------
// Treść błędu z Edge Function (FunctionsHttpError trzyma odpowiedź w context).
async function fnError(error: unknown, fallback: string): Promise<Error> {
  const res = (error as { context?: Response })?.context
  if (res && typeof res.json === 'function') {
    const b = await res.json().catch(() => null)
    if (b?.message) return new Error(b.message)
  }
  return new Error(fallback)
}

export async function generateBeat(req: BeatRequest, onPhase?: (p: JobPhase) => void): Promise<Asset> {
  if (DEMO) {
    const s = load(); if (!s.sub.active) throw new Error('Generowanie wymaga aktywnej subskrypcji')
    demoCoins(s, -1, 'beat_generation'); save(s); changed()
    await new Promise((r) => setTimeout(r, 1800))
    const blob = await synthDemoBeat(req.bpm, req.minor)
    const name = req.prompt.trim().slice(0, 40) || req.style
    return uploadAsset(blob, 'beat', null, { name, bpm: req.bpm, key: req.minor ? 'moll' : 'dur', style: req.style, duration: 32, generated: true })
  }
  const { data, error } = await supabase!.functions.invoke('beat-create', { body: req })
  if (error) throw await fnError(error, 'Nie udało się zamówić bitu')
  changed()
  const jobId = data.job_id as string
  onPhase?.(data.status)
  const until = Date.now() + 12 * 60_000
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 3000))
    const { data: job } = await supabase!.from('jobs').select('status, result_asset_id, error').eq('id', jobId).single()
    if (!job) continue
    if (job.status === 'done' && job.result_asset_id) {
      const { data: asset, error: e2 } = await supabase!.from('assets').select('*').eq('id', job.result_asset_id).single()
      if (e2) throw e2
      onPhase?.('done'); changed(); return asset
    }
    if (job.status === 'failed' || job.status === 'cancelled') { changed(); throw new Error('Nie udało się wygenerować bitu. Moneta wróciła na konto.') }
    onPhase?.(job.status)
  }
  throw new Error('Generowanie trwa dłużej niż zwykle. Bit pojawi się w zakładce Bity, a przy błędzie moneta wróci.')
}

// ---------- okres próbny: 2 projekty z miksem i masterem ----------
// Usunięcie projektu nie zwraca miejsca; limit można raz odnowić. Pilnuje serwer (trial_claim, strażnik masterów).
export interface TrialStatus { trial: boolean; limit: number; used: number; projects: string[]; resetsLeft: number }
const demoTrialKey = 'brd-demo-trial-v1'
const demoTrial = (): { claims: { p: string; reset: boolean }[]; resets: number } => { try { return JSON.parse(localStorage.getItem(demoTrialKey) || '') } catch { return { claims: [], resets: 0 } } }
const toTrial = (d: { trial: boolean; limit: number; used: number; projects: string[]; resets_left: number }): TrialStatus =>
  ({ trial: !!d.trial, limit: d.limit, used: d.used, projects: d.projects ?? [], resetsLeft: d.resets_left })
export async function getTrialStatus(): Promise<TrialStatus> {
  if (DEMO) {
    const t = demoTrial()
    return { trial: load().sub.status === 'trial', limit: 2, used: t.claims.filter((c) => !c.reset).length, projects: t.claims.map((c) => c.p), resetsLeft: Math.max(0, 1 - t.resets) }
  }
  return cached('trial', async () => {
    const { data, error } = await supabase!.rpc('trial_status')
    if (error) throw error
    return toTrial(data)
  })
}
const keepTrial = (t: TrialStatus) => { const k = cacheKey('trial'); if (k) try { localStorage.setItem(k, JSON.stringify(t)) } catch { /* pełna pamięć */ } return t }
// Odblokowuje miks i master w projekcie (w okresie próbnym zajmuje 1 z 2 miejsc).
export async function trialClaim(projectId: string): Promise<TrialStatus> {
  if (DEMO) {
    const st = await getTrialStatus(); if (!st.trial || st.projects.includes(projectId)) return st
    if (st.used >= st.limit) throw new Error(SLOT_ERR.limit_trial_projects)
    const t = demoTrial(); t.claims.push({ p: projectId, reset: false }); localStorage.setItem(demoTrialKey, JSON.stringify(t)); return getTrialStatus()
  }
  const { data, error } = await supabase!.rpc('trial_claim', { p_project: projectId })
  if (error) throw new Error(limitError(error) ?? errMsg(error))
  return keepTrial(toTrial(data))
}
export async function trialReset(): Promise<TrialStatus> {
  if (DEMO) {
    const t = demoTrial(); if (t.resets >= 1) throw new Error(SLOT_ERR.no_resets_left)
    t.resets++; t.claims.forEach((c) => (c.reset = true)); localStorage.setItem(demoTrialKey, JSON.stringify(t)); changed(); return getTrialStatus()
  }
  const { data, error } = await supabase!.rpc('trial_reset')
  if (error) throw new Error(limitError(error) ?? errMsg(error))
  const t = keepTrial(toTrial(data)); changed(); return t
}

// ---------- ścieżki wokalu (główna + dodatkowe) ----------
// Główny wokal jest zawsze i nie jest zapisany w tabeli; dodatkowe ścieżki liczą się do limitu projektu (4, w rocznym 8).
export type TrackRole = 'double' | 'adlib' | 'harmony' | 'other'
export interface Track { id: string; project_id: string; name: string; role: TrackRole; gain: number; pan: number; muted: boolean; created_at: string }
export const MAIN_TRACK = 'main'
export const ROLE_DEFAULTS: Record<TrackRole, { name: string; gain: number; pan: number }> = {
  double: { name: 'Dubel', gain: 0.55, pan: 0 }, adlib: { name: 'Adliby', gain: 0.6, pan: 0.35 },
  harmony: { name: 'Chórki', gain: 0.45, pan: -0.35 }, other: { name: 'Ścieżka', gain: 0.7, pan: 0 },
}
const demoTracksKey = 'brd-demo-tracks-v1'
const demoTracks = (): Track[] => { try { return JSON.parse(localStorage.getItem(demoTracksKey) || '[]') } catch { return [] } }
const demoExtraTracks = () => Number(localStorage.getItem('brd-demo-tracks-extra') || 0)
export async function listTracks(projectId: string): Promise<Track[]> {
  if (DEMO) return demoTracks().filter((t) => t.project_id === projectId)
  return cached(`tracks:${projectId}`, async () => {
    const { data, error } = await supabase!.from('project_tracks').select('id, project_id, name, role, gain, pan, muted, created_at').eq('project_id', projectId).order('created_at')
    if (error) throw error
    return data as Track[]
  })
}
export async function createTrack(projectId: string, role: TrackRole): Promise<Track> {
  const d = ROLE_DEFAULTS[role]
  if (DEMO) {
    const all = demoTracks(); const lim = await getProjectLimits(projectId)
    if (all.filter((t) => t.project_id === projectId).length + 1 >= lim.tracks) throw new Error(SLOT_ERR.limit_tracks)
    const t: Track = { id: uid(), project_id: projectId, name: d.name, role, gain: d.gain, pan: d.pan, muted: false, created_at: now() }
    all.push(t); localStorage.setItem(demoTracksKey, JSON.stringify(all)); changed(); return t
  }
  const { data, error } = await supabase!.from('project_tracks').insert({ project_id: projectId, role, name: d.name, gain: d.gain, pan: d.pan })
    .select('id, project_id, name, role, gain, pan, muted, created_at').single()
  if (error) throw new Error(limitError(error) ?? errMsg(error))
  changed(); return data as Track
}
export async function updateTrack(id: string, patch: Partial<Pick<Track, 'name' | 'gain' | 'pan' | 'muted'>>) {
  if (DEMO) { const all = demoTracks(); const t = all.find((x) => x.id === id); if (t) Object.assign(t, patch); localStorage.setItem(demoTracksKey, JSON.stringify(all)); return }
  const { error } = await supabase!.from('project_tracks').update(patch).eq('id', id)
  if (error) throw error
}
// Usuwa ścieżkę razem z jej nagraniami w telefonie.
export async function deleteTrack(t: Track, takes: Asset[]) {
  for (const a of takes.filter((x) => x.meta.track === t.id)) await deleteAsset(a).catch(() => {})
  if (DEMO) { localStorage.setItem(demoTracksKey, JSON.stringify(demoTracks().filter((x) => x.id !== t.id))); changed(); return }
  const { error } = await supabase!.from('project_tracks').delete().eq('id', t.id)
  if (error) throw error
  changed()
}
// +1 ścieżka w każdym projekcie, na stałe dla całego konta, za 1 BRD Coin (decyzja Dawida 6.12.2026).
export async function buyTrackSlots(): Promise<void> {
  if (DEMO) {
    const s = load(); if (!s.sub.active) throw new Error(SLOT_ERR.no_subscription)
    if (s.balance < 1) throw new Error(SLOT_ERR.insufficient_coins)
    demoCoins(s, -1, 'project_slot'); save(s)
    localStorage.setItem('brd-demo-tracks-extra', String(demoExtraTracks() + 1)); changed(); return
  }
  const { error } = await supabase!.rpc('buy_account_slot', { p_kind: 'tracks', p_ref: uid() })
  if (error) throw new Error(limitError(error) ?? 'Nie udało się dokupić ścieżek. Spróbuj ponownie.')
  changed()
}

// ---------- limit masterów: co 7 dni od pierwszego mastera, jeden na całe konto ----------
// Usunięcie mastera nie zwalnia miejsca. Master powstaje w telefonie, więc każdy nowy zgłaszamy serwerowi (master_use).
export interface MasterWeek { used: number; limit: number; resetsAt: string | null }
const demoWeekKey = (_p: string) => 'brd-demo-master-week'
function demoWeek(p: string): { start: number; used: number } {
  try { const w = JSON.parse(localStorage.getItem(demoWeekKey(p)) || ''); if (Date.now() < w.start + 7 * 864e5) return w } catch { /* brak */ }
  return { start: 0, used: 0 }
}
export async function getMasterWeek(projectId: string): Promise<MasterWeek> {
  if (DEMO) {
    const w = demoWeek(projectId), lim = await getProjectLimits(projectId)
    return { used: w.used, limit: lim.masters, resetsAt: w.start ? new Date(w.start + 7 * 864e5).toISOString() : null }
  }
  const { data, error } = await supabase!.rpc('master_week_status', { p_project: projectId })
  if (error) throw error
  return { used: data.used, limit: data.limit, resetsAt: data.resets_at }
}
export async function masterUse(projectId: string): Promise<MasterWeek> {
  if (DEMO) {
    const w = demoWeek(projectId), lim = await getProjectLimits(projectId)
    if (w.used >= lim.masters) throw new Error(SLOT_ERR.limit_masters_week)
    const n = { start: w.start || Date.now(), used: w.used + 1 }
    localStorage.setItem(demoWeekKey(projectId), JSON.stringify(n)); return getMasterWeek(projectId)
  }
  const { data, error } = await supabase!.rpc('master_use', { p_project: projectId, p_ref: uid() })
  if (error) throw new Error(isOffline(error) ? 'Do zrobienia mastera potrzebny jest internet (sprawdzam limit).' : limitError(error) ?? errMsg(error))
  return { used: data.used, limit: data.limit, resetsAt: data.resets_at }
}
