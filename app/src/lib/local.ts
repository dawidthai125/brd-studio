// Pliki sesji (podejścia, miksy, mastery) zapisane w pamięci telefonu, nie na serwerze.
// Układ: brd/<id konta>/<id projektu>/<id pliku>.<rozszerzenie> + brd/<id konta>/index.json z opisami.
// Usunięcie aplikacji kasuje te pliki – ważne mastery można zapisać w chmurze (api.cloudCopy).
import { Capacitor } from '@capacitor/core'
import type { Asset, AssetKind } from './api'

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

let cache: { uid: string; items: Asset[] } | null = null
async function readIndex(uid: string): Promise<Asset[]> {
  if (cache?.uid === uid) return cache.items
  const { Filesystem, Directory, Encoding } = await fs()
  let items: Asset[] = []
  try { items = JSON.parse((await Filesystem.readFile({ path: indexPath(uid), directory: Directory.Data, encoding: Encoding.UTF8 })).data as string) } catch { items = [] }
  cache = { uid, items }
  return items
}
async function writeIndex(uid: string, items: Asset[]) {
  const { Filesystem, Directory, Encoding } = await fs()
  await Filesystem.writeFile({ path: indexPath(uid), directory: Directory.Data, encoding: Encoding.UTF8, recursive: true, data: JSON.stringify(items) })
  cache = { uid, items }
}

export const isLocal = (a: Asset) => a.storage_path.startsWith('local:')
const filePath = (a: Asset) => a.storage_path.slice('local:'.length)

export async function localList(uid: string, filter: { projectId?: string; kind?: AssetKind }): Promise<Asset[]> {
  return (await readIndex(uid)).filter((a) => (!filter.projectId || a.project_id === filter.projectId) && (!filter.kind || a.kind === filter.kind))
}

export async function localSave(uid: string, blob: Blob, kind: AssetKind, projectId: string | null, meta: Record<string, unknown>, source: string, ext: string): Promise<Asset> {
  const { Filesystem, Directory } = await fs()
  const id = crypto.randomUUID()
  const path = `${root(uid)}/${projectId ?? 'bez-projektu'}/${id}.${ext}`
  await Filesystem.writeFile({ path, directory: Directory.Data, recursive: true, data: await toBase64(blob.slice(0, CHUNK)) })
  for (let o = CHUNK; o < blob.size; o += CHUNK) await Filesystem.appendFile({ path, directory: Directory.Data, data: await toBase64(blob.slice(o, o + CHUNK)) })
  const a: Asset = { id, project_id: projectId, kind, source, storage_path: 'local:' + path, duration_s: (meta.duration as number) ?? null,
    meta: { ...meta, local: true, mime: blob.type }, created_at: new Date().toISOString() }
  await writeIndex(uid, [a, ...(await readIndex(uid))])
  return a
}

export async function localPatch(uid: string, id: string, meta: Record<string, unknown>) {
  const items = await readIndex(uid)
  await writeIndex(uid, items.map((a) => (a.id === id ? { ...a, meta: { ...a.meta, ...meta } } : a)))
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
  await Filesystem.deleteFile({ path: filePath(a), directory: Directory.Data }).catch(() => {})
  await writeIndex(uid, (await readIndex(uid)).filter((x) => x.id !== a.id))
}
export async function localDeleteProject(uid: string, projectId: string) {
  const { Filesystem, Directory } = await fs()
  await Filesystem.rmdir({ path: `${root(uid)}/${projectId}`, directory: Directory.Data, recursive: true }).catch(() => {})
  await writeIndex(uid, (await readIndex(uid)).filter((x) => x.project_id !== projectId))
}
export async function localWipe(uid: string) {
  const { Filesystem, Directory } = await fs()
  await Filesystem.rmdir({ path: root(uid), directory: Directory.Data, recursive: true }).catch(() => {})
  cache = null
}
