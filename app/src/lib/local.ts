// Pliki sesji (podejścia, miksy, mastery) zapisane w pamięci telefonu, nie na serwerze.
// Układ: brd/<id konta>/<id projektu>/<id pliku>.<rozszerzenie> + brd/<id konta>/index.json z opisami.
// Usunięcie aplikacji kasuje te pliki – ważne mastery można zapisać w chmurze (api.cloudCopy).
import { Capacitor } from '@capacitor/core'
import type { Asset, AssetKind } from './api'
import type { DraftFile } from './drafts'

const NATIVE = Capacitor.isNativePlatform()
const CHUNK = 3 * 1024 * 1024
const fs = () => import('@capacitor/filesystem')

const toBase64 = (b: Blob) => new Promise<string>((res, rej) => {
  const r = new FileReader()
  r.onload = () => res(String(r.result).slice(String(r.result).indexOf(',') + 1))
  r.onerror = () => rej(r.error)
  r.readAsDataURL(b)
})
const root = (uid: string) => `brd/${uid}`
const indexPath = (uid: string) => `${root(uid)}/index.json`

// Spis nagrań ma kopię (index.bak.json), zapisywaną zawsze po głównym pliku: przerwany zapis (ubicie aplikacji, brak
// miejsca) psuje najwyżej jeden z nich. Dawniej nieczytelny spis był brany za pusty i następny zapis kasował z listy
// wszystkie wcześniejsze nagrania.
const backupPath = (uid: string) => `${root(uid)}/index.bak.json`
let cache: { uid: string; items: Asset[]; backedUp: boolean } | null = null
let loading: { uid: string; p: Promise<Asset[]> } | null = null
const missing = (e: unknown) => /not exist|OS-PLUG-FILE-0008/i.test(`${(e as Error)?.message} ${(e as { code?: string })?.code}`)

async function readItems(path: string): Promise<Asset[] | null> {
  const { Filesystem, Directory, Encoding } = await fs()
  try {
    const v = JSON.parse((await Filesystem.readFile({ path, directory: Directory.Data, encoding: Encoding.UTF8 })).data as string)
    return Array.isArray(v) ? v : null
  } catch { return null }
}
const MIME: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', webm: 'audio/webm' }
// Odtworzenie spisu: kopia + pliki, których w niej nie ma. Błąd odczytu katalogu przerywa (nie wolno uznać spisu za pusty).
async function rebuild(uid: string): Promise<Asset[]> {
  const { Filesystem, Directory } = await fs()
  const ls = (path: string) => Filesystem.readdir({ path, directory: Directory.Data }).then((r) => r.files, (e) => { if (missing(e)) return []; throw e })
  const top = await ls(root(uid))
  if (!top.length) return []
  const found = new Map<string, Asset>()
  for (const d of top.filter((f) => f.type === 'directory')) for (const f of await ls(`${root(uid)}/${d.name}`)) {
    const m = /^([0-9a-f-]{36})\.(\w+)$/i.exec(f.name)
    if (!m || !MIME[m[2]] || !f.size) continue
    const path = `${root(uid)}/${d.name}/${f.name}`
    found.set('local:' + path, { id: m[1], project_id: d.name === 'bez-projektu' ? null : d.name, kind: 'take', source: 'record', storage_path: 'local:' + path, duration_s: null,
      meta: { local: true, mime: MIME[m[2]], recovered: true }, created_at: new Date(f.mtime || Date.now()).toISOString() })
  }
  const kept = ((await readItems(backupPath(uid))) ?? []).filter((a) => found.delete(a.storage_path))
  const lost = [...found.values()].sort((a, b) => a.created_at.localeCompare(b.created_at))
  lost.forEach((a, i) => { a.meta.name = `Odzyskane nagranie ${i + 1}` })
  return [...lost.reverse(), ...kept]
}
async function readIndex(uid: string): Promise<Asset[]> {
  if (cache?.uid === uid) return cache.items
  if (loading?.uid === uid) return loading.p
  const p = (async () => {
    const main = await readItems(indexPath(uid))
    const items = main ?? await rebuild(uid)
    cache = { uid, items, backedUp: false }
    if (!main && items.length) await writeIndex(uid, items).catch(() => {})
    return items
  })().finally(() => { loading = null })
  loading = { uid, p }
  return p
}
async function writeIndex(uid: string, items: Asset[]) {
  const { Filesystem, Directory, Encoding } = await fs()
  const put = (path: string, v: Asset[]) => Filesystem.writeFile({ path, directory: Directory.Data, encoding: Encoding.UTF8, recursive: true, data: JSON.stringify(v) })
  // pierwszy zapis po starcie: kopia dotychczasowego spisu, zanim ruszymy główny plik
  if (cache?.uid === uid && !cache.backedUp && cache.items.length) await put(backupPath(uid), cache.items).catch(() => {})
  await put(indexPath(uid), items)
  cache = { uid, items, backedUp: true }
  await put(backupPath(uid), items).catch(() => {})
}
// Zmiany spisu po kolei: dwie naraz (np. zapis nagrania i opis innego) nadpisywały się nawzajem.
let indexQueue: Promise<unknown> = Promise.resolve()
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const p = indexQueue.then(fn)
  indexQueue = p.catch(() => {})
  return p
}
const changeIndex = (uid: string, fn: (items: Asset[]) => Asset[]) => queued(async () => writeIndex(uid, fn(await readIndex(uid))))

export const isLocal = (a: Asset) => a.storage_path.startsWith('local:')
const filePath = (a: Asset) => a.storage_path.slice('local:'.length)

export async function localList(uid: string, filter: { projectId?: string; kind?: AssetKind }): Promise<Asset[]> {
  return (await readIndex(uid)).filter((a) => (!filter.projectId || a.project_id === filter.projectId) && (!filter.kind || a.kind === filter.kind))
}

export async function localSave(uid: string, blob: Blob, kind: AssetKind, projectId: string | null, meta: Record<string, unknown>, source: string, ext: string): Promise<Asset> {
  const { Filesystem, Directory } = await fs()
  // spis wczytany przed zapisem pliku: inaczej odtwarzanie spisu wzięłoby ten plik za zgubione nagranie i go zdublowało
  await readIndex(uid)
  const id = crypto.randomUUID()
  const path = `${root(uid)}/${projectId ?? 'bez-projektu'}/${id}.${ext}`
  await Filesystem.writeFile({ path, directory: Directory.Data, recursive: true, data: await toBase64(blob.slice(0, CHUNK)) })
  for (let o = CHUNK; o < blob.size; o += CHUNK) await Filesystem.appendFile({ path, directory: Directory.Data, data: await toBase64(blob.slice(o, o + CHUNK)) })
  const a: Asset = { id, project_id: projectId, kind, source, storage_path: 'local:' + path, duration_s: (meta.duration as number) ?? null,
    meta: { ...meta, local: true, mime: blob.type }, created_at: new Date().toISOString() }
  // bez wpisu w spisie plik byłby niewidoczny i zajmował miejsce (ponowna próba zapisuje go od nowa)
  try { await changeIndex(uid, (items) => [a, ...items.filter((x) => x.id !== id)]) }
  catch (e) { await Filesystem.deleteFile({ path, directory: Directory.Data }).catch(() => {}); throw e }
  return a
}

export async function localPatch(uid: string, id: string, meta: Record<string, unknown>) {
  await changeIndex(uid, (items) => items.map((a) => (a.id === id ? { ...a, meta: { ...a.meta, ...meta } } : a)))
}

// Wybrane podejście (gwiazdka) każdej ścieżki: mały plik obok nagrań projektu. localStorage WebView trafia na dysk
// z opóźnieniem kilku sekund, więc wybór tuż przed ubiciem aplikacji przepadał. Osobny plik na ścieżkę: przerwany
// zapis psuje najwyżej jeden wybór, a wtedy zostaje wartość z localStorage.
const choicePath = (uid: string, projectId: string, track: string) => `${root(uid)}/${projectId}/wybor-${track}.txt`
let choiceQueue: Promise<unknown> = Promise.resolve()
export function localChoiceSave(uid: string, projectId: string, track: string, takeId: string): Promise<void> {
  // po kolei: przy szybkim klikaniu wygrywa ostatni wybór
  const p = choiceQueue.then(async () => {
    const { Filesystem, Directory, Encoding } = await fs()
    await Filesystem.writeFile({ path: choicePath(uid, projectId, track), directory: Directory.Data, encoding: Encoding.UTF8, recursive: true, data: takeId })
  })
  choiceQueue = p.catch(() => {})
  return p
}
export async function localChoices(uid: string, projectId: string): Promise<Record<string, string>> {
  const { Filesystem, Directory, Encoding } = await fs()
  const out: Record<string, string> = {}
  const dir = await Filesystem.readdir({ path: `${root(uid)}/${projectId}`, directory: Directory.Data }).catch(() => ({ files: [] }))
  for (const f of dir.files) {
    const m = /^wybor-(.+)\.txt$/.exec(f.name); if (!m) continue
    const v = await Filesystem.readFile({ path: choicePath(uid, projectId, m[1]), directory: Directory.Data, encoding: Encoding.UTF8 }).then((r) => String(r.data).trim(), () => '')
    if (/^[0-9a-f-]{36}$/i.test(v)) out[m[1]] = v
  }
  return out
}

// Szkic tekstu w dwóch plikach na zmianę (szkic-<arkusz>.0/.1.txt): przerwany zapis psuje tylko nowszy, starszy zostaje.
// Wysłany szkic nie jest kasowany, tylko oznaczany (done), żeby spóźniony localStorage nie przywrócił starej treści.
const draftPath = (uid: string, projectId: string, id: string, slot: number) => `${root(uid)}/${projectId}/szkic-${id}.${slot}.txt`
const draftSlot = new Map<string, number>() // ostatnio dobrze zapisany plik arkusza
const draftNext = new Map<string, DraftFile>() // najnowsza treść czekająca na zapis (szybkie pisanie zapisuje tylko ostatnią)
const draftBusy = new Set<string>()
export async function localDraftSave(uid: string, projectId: string, id: string, d: DraftFile): Promise<void> {
  const key = `${uid}/${projectId}/${id}`
  draftNext.set(key, d)
  if (draftBusy.has(key)) return
  draftBusy.add(key)
  try {
    const { Filesystem, Directory, Encoding } = await fs()
    for (let v = draftNext.get(key); v; v = draftNext.get(key)) {
      draftNext.delete(key)
      const slot = draftSlot.get(key) === 0 ? 1 : 0
      await Filesystem.writeFile({ path: draftPath(uid, projectId, id, slot), directory: Directory.Data, encoding: Encoding.UTF8, recursive: true, data: JSON.stringify(v) })
      draftSlot.set(key, slot)
    }
  } finally { draftBusy.delete(key) }
}
export async function localDrafts(uid: string, projectId: string): Promise<Map<string, DraftFile>> {
  const { Filesystem, Directory, Encoding } = await fs()
  const out = new Map<string, DraftFile>()
  const dir = await Filesystem.readdir({ path: `${root(uid)}/${projectId}`, directory: Directory.Data }).catch(() => ({ files: [] }))
  await Promise.all(dir.files.map(async (f) => {
    const m = /^szkic-(.+)\.([01])\.txt$/.exec(f.name); if (!m) return
    try {
      const v = JSON.parse(String((await Filesystem.readFile({ path: draftPath(uid, projectId, m[1], Number(m[2])), directory: Directory.Data, encoding: Encoding.UTF8 })).data)) as DraftFile
      if (typeof v?.at !== 'number' || !(v.done || (typeof v.body === 'string' && typeof v.base === 'string'))) return
      if ((out.get(m[1])?.at ?? -1) >= v.at) return
      out.set(m[1], v); draftSlot.set(`${uid}/${projectId}/${m[1]}`, Number(m[2]))
    } catch { /* przerwany zapis: liczy się drugi plik */ }
  }))
  return out
}

// Adres do odtwarzania: w aplikacji plik serwowany przez WebView (bez przesyłania przez most), w przeglądarce blob.
export async function localUrl(a: Asset): Promise<string | null> {
  const { Filesystem, Directory } = await fs()
  try {
    if (NATIVE) { const { uri } = await Filesystem.getUri({ path: filePath(a), directory: Directory.Data }); return Capacitor.convertFileSrc(uri) }
    const r = await Filesystem.readFile({ path: filePath(a), directory: Directory.Data })
    const data = r.data instanceof Blob ? r.data : await (await fetch(`data:${a.meta.mime || 'audio/wav'};base64,${r.data}`)).blob()
    return URL.createObjectURL(data)
  } catch { return null }
}
export async function localBlob(a: Asset): Promise<Blob> {
  const u = await localUrl(a)
  if (!u) throw new Error('Nie ma tego pliku w telefonie')
  return (await fetch(u)).blob()
}

export async function localDelete(uid: string, a: Asset) {
  const { Filesystem, Directory } = await fs()
  await changeIndex(uid, (items) => items.filter((x) => x.id !== a.id))
  await Filesystem.deleteFile({ path: filePath(a), directory: Directory.Data }).catch(() => {})
}
export async function localDeleteProject(uid: string, projectId: string) {
  const { Filesystem, Directory } = await fs()
  await changeIndex(uid, (items) => items.filter((x) => x.project_id !== projectId))
  await Filesystem.rmdir({ path: `${root(uid)}/${projectId}`, directory: Directory.Data, recursive: true }).catch(() => {})
}
export async function localWipe(uid: string) {
  const { Filesystem, Directory } = await fs()
  await queued(async () => {
    await Filesystem.rmdir({ path: root(uid), directory: Directory.Data, recursive: true }).catch(() => {})
    cache = null
  })
}
