// Jedno API dla ekranów. Na żywo: Supabase (RLS). Demo: localStorage + pliki w pamięci.
import { supabase, DEMO } from './supabase'
import { synthDemoBeat } from './audio'

export type AssetKind = 'beat' | 'take' | 'mix' | 'master'
export interface Project { id: string; title: string; bpm: number | null; musical_key: string | null; beat_asset_id: string | null; updated_at: string }
export interface Asset { id: string; project_id: string | null; kind: AssetKind; source: string; storage_path: string; duration_s: number | null; meta: Record<string, unknown>; created_at: string }
export interface Subscription { active: boolean; status: 'none' | 'trial' | 'active' | 'expired'; until: string | null }
export interface LedgerRow { id: number | string; delta: number; reason: string; created_at: string }
export interface CoinPack { product_id: string; coins: number; price_pln: number }
export interface BeatRequest { prompt: string; style: string; bpm: number; minor: boolean; seconds: number }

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
function changed() { listeners.forEach((f) => f()) }

// ---------- konto ----------
export async function currentUser(): Promise<{ id: string; email: string | null } | null> {
  if (DEMO) { const u = load().user; return u ? { id: 'demo', email: u } : null }
  const { data } = await supabase!.auth.getUser()
  return data.user ? { id: data.user.id, email: data.user.email ?? null } : null
}
export function onAuth(fn: () => void) {
  if (DEMO) return onChange(fn)
  const { data } = supabase!.auth.onAuthStateChange(() => fn())
  return () => data.subscription.unsubscribe()
}
export async function signInEmail(email: string, password: string, register: boolean) {
  if (DEMO) { const s = load(); s.user = email; save(s); changed(); return }
  const r = register ? await supabase!.auth.signUp({ email, password }) : await supabase!.auth.signInWithPassword({ email, password })
  if (r.error) throw r.error
}
export async function signInProvider(provider: 'apple' | 'google') {
  if (DEMO) { const s = load(); s.user = provider === 'apple' ? 'Apple ID' : 'Google'; save(s); changed(); return }
  const { error } = await supabase!.auth.signInWithOAuth({ provider })
  if (error) throw error
}
export async function signOut() {
  if (DEMO) { const s = load(); s.user = null; save(s); changed(); return }
  await supabase!.auth.signOut()
}
export async function deleteAccount() {
  if (DEMO) { localStorage.removeItem(LS); blobs.clear(); changed(); return }
  const { data, error } = await supabase!.functions.invoke('account-delete', { body: { confirm: 'USUŃ' } })
  if (error || !data?.ok) throw new Error('Nie udało się usunąć konta. Spróbuj ponownie.')
  await supabase!.auth.signOut()
}
export async function startDemo() { const s = load(); s.user = 'demo@brd.studio'; save(s); changed() }

// ---------- subskrypcja i monety ----------
export async function getSubscription(): Promise<Subscription> {
  if (DEMO) return load().sub
  const { data } = await supabase!.from('subscriptions').select('status, trial_ends_at, current_period_end').order('updated_at', { ascending: false }).limit(1)
  const r = data?.[0]
  if (!r) return { active: false, status: 'none', until: null }
  const until = r.current_period_end ?? r.trial_ends_at
  const active = ['trial', 'active', 'grace'].includes(r.status) && !!until && new Date(until) > new Date()
  return { active, status: r.status === 'trial' ? 'trial' : active ? 'active' : 'expired', until }
}
export async function startTrial() {
  if (!DEMO) throw new NotReadyError('Zakup przez App Store / Google Play podłączymy w etapie płatności.')
  const s = load(); s.sub = { active: true, status: 'trial', until: new Date(Date.now() + 3 * 864e5).toISOString() }; save(s); changed()
}
export async function demoFirstPayment() {
  const s = load(); s.sub = { active: true, status: 'active', until: new Date(Date.now() + 30 * 864e5).toISOString() }
  demoCoins(s, 10, 'subscription_grant'); save(s); changed()
}
export async function getBalance(): Promise<number> {
  if (DEMO) return load().balance
  const { data } = await supabase!.from('wallets').select('balance').maybeSingle()
  return data?.balance ?? 0
}
export async function getLedger(): Promise<LedgerRow[]> {
  if (DEMO) return load().ledger.slice(0, 30)
  const { data } = await supabase!.from('coin_ledger').select('id, delta, reason, created_at').order('created_at', { ascending: false }).limit(30)
  return data ?? []
}
export async function getPacks(): Promise<CoinPack[]> {
  const fallback = [{ product_id: 'brd_coins_10', coins: 10, price_pln: 14.99 }, { product_id: 'brd_coins_50', coins: 50, price_pln: 39.99 }]
  if (DEMO) return fallback
  const { data } = await supabase!.from('coin_products').select('product_id, coins, price_pln, platform').eq('platform', 'ios').order('coins')
  return data?.length ? data.map((d) => ({ product_id: d.product_id, coins: d.coins, price_pln: Number(d.price_pln) })) : fallback
}
export async function buyPack(p: CoinPack) {
  if (!DEMO) throw new NotReadyError('Zakup monet w sklepie podłączymy w etapie płatności.')
  const s = load(); if (!s.sub.active) throw new Error('Pakiety są dla osób z aktywną subskrypcją')
  demoCoins(s, p.coins, 'purchase'); save(s); changed()
}

// ---------- projekty ----------
export async function listProjects(): Promise<Project[]> {
  if (DEMO) return load().projects.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  const { data, error } = await supabase!.from('projects').select('*').order('updated_at', { ascending: false })
  if (error) throw error
  return data
}
export async function getProject(id: string): Promise<Project | null> {
  if (DEMO) return load().projects.find((p) => p.id === id) ?? null
  const { data } = await supabase!.from('projects').select('*').eq('id', id).maybeSingle()
  return data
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
  const { error } = await supabase!.from('projects').update(patch).eq('id', id)
  if (error) throw error
  changed()
}
export async function deleteProject(id: string) {
  if (DEMO) { const s = load(); s.projects = s.projects.filter((p) => p.id !== id); s.assets = s.assets.filter((a) => a.project_id !== id); save(s); changed(); return }
  const { error } = await supabase!.from('projects').delete().eq('id', id)
  if (error) throw error
  changed()
}

// ---------- pliki audio ----------
export async function listAssets(filter: { projectId?: string; kind?: AssetKind }): Promise<Asset[]> {
  if (DEMO) {
    return load().assets
      .filter((a) => (!filter.projectId || a.project_id === filter.projectId) && (!filter.kind || a.kind === filter.kind))
      .filter((a) => blobs.has(a.storage_path) || a.meta.demo)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
  }
  let q = supabase!.from('assets').select('*').order('created_at', { ascending: false })
  if (filter.projectId) q = q.eq('project_id', filter.projectId)
  if (filter.kind) q = q.eq('kind', filter.kind)
  const { data, error } = await q
  if (error) throw error
  return data
}
export async function uploadAsset(blob: Blob, kind: AssetKind, projectId: string | null, meta: Record<string, unknown>, source: 'upload' | 'record' = 'upload'): Promise<Asset> {
  const ext = blob.type.includes('wav') ? 'wav' : blob.type.includes('mp4') ? 'm4a' : blob.type.includes('mpeg') ? 'mp3' : 'webm'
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
  if (error) throw error
  changed(); return data
}
export async function assetUrl(a: Asset): Promise<string | null> {
  if (DEMO) { const b = blobs.get(a.storage_path); return b ? URL.createObjectURL(b) : null }
  const { data } = await supabase!.storage.from('audio').createSignedUrl(a.storage_path, 3600)
  return data?.signedUrl ?? null
}
export async function deleteAsset(a: Asset) {
  if (DEMO) { const s = load(); s.assets = s.assets.filter((x) => x.id !== a.id); save(s); blobs.delete(a.storage_path); changed(); return }
  await supabase!.storage.from('audio').remove([a.storage_path])
  const { error } = await supabase!.from('assets').delete().eq('id', a.id)
  if (error) throw error
  changed()
}

// ---------- zadania serwera (generowanie bitu, mastering) ----------
export async function generateBeat(req: BeatRequest): Promise<Asset> {
  if (DEMO) {
    const s = load(); if (!s.sub.active) throw new Error('Generowanie wymaga aktywnej subskrypcji')
    demoCoins(s, -1, 'beat_generation'); save(s); changed()
    await new Promise((r) => setTimeout(r, 1800))
    const blob = await synthDemoBeat(req.bpm, req.minor)
    const name = req.prompt.trim().slice(0, 40) || req.style
    return uploadAsset(blob, 'beat', null, { name, bpm: req.bpm, key: req.minor ? 'moll' : 'dur', style: req.style, duration: 32, generated: true })
  }
  const { data, error } = await supabase!.functions.invoke('beat-create', { body: req })
  if (error) throw new NotReadyError('Generowanie bitów uruchomimy po podłączeniu serwera GPU.')
  changed(); return data as Asset
}
export async function requestMaster(projectId: string, mix: Blob): Promise<Asset> {
  if (DEMO) {
    await new Promise((r) => setTimeout(r, 2200))
    return uploadAsset(mix, 'master', projectId, { name: 'Master', lufs: -14, demo_note: 'w demo master = miks' })
  }
  const { data, error } = await supabase!.functions.invoke('master-create', { body: { projectId } })
  if (error) throw new NotReadyError('Mastering na serwerze uruchomimy w etapie 3.')
  return data as Asset
}
