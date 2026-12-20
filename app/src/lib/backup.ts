// Kopia projektu w pliku .brdproj (zip): projekt, teksty, ścieżki, ustawienia miksu i nagrania z telefonu.
// Plik zapisujesz przez „Udostępnij” (Pliki, iCloud, Dysk Google) – bez naszego serwera. Import tworzy nowy projekt.
import { zip, unzip, strToU8, strFromU8 } from 'fflate'
import {
  getProject, createProject, updateProject, listAssets, assetUrl, uploadAsset, listNotes, createNote, saveNote, syncDraftFiles,
  listTracks, createTrack, updateTrack, listCatalog, isCatalog, NOTE_CHARS, type Asset, type Track, type TrackRole,
} from './api'
import { fileToMp3 } from './mp3'
import { draftBody } from './drafts'

const FORMAT = 'brdproj'
const VERSION = 1
const keysOf = (id: string) => [`brd-mix-${id}`, `brd-main-take-${id}`, `brd-frag-${id}`, `brd-mix-${id}-done`]

interface Manifest {
  format: string; version: number; created_at: string
  project: { title: string; bpm: number | null; musical_key: string | null; catalog_beat_id: string | null; own_beat: string | null }
  notes: { title: string; body: string }[]
  tracks: { id: string; name: string; role: TrackRole; gain: number; pan: number; muted: boolean }[]
  assets: { id: string; kind: Asset['kind']; file: string; mime: string; meta: Record<string, unknown>; created_at: string }[]
  settings: Record<string, string>
}

const zipAsync = (files: Record<string, Uint8Array>) => new Promise<Uint8Array>((res, rej) => zip(files, { level: 0 }, (e, d) => (e ? rej(e) : res(d))))
const unzipAsync = (d: Uint8Array) => new Promise<Record<string, Uint8Array>>((res, rej) => unzip(d, (e, f) => (e ? rej(e) : res(f))))
const extOf = (mime: string) => (mime.includes('wav') ? 'wav' : mime.includes('mpeg') ? 'mp3' : mime.includes('mp4') ? 'm4a' : 'bin')

export async function exportProject(id: string, onStep?: (t: string) => void): Promise<{ blob: Blob; name: string; missing: string[] }> {
  const p = await getProject(id)
  if (!p) throw new Error('Nie ma takiego projektu')
  onStep?.('Zbieram nagrania')
  await syncDraftFiles(id) // niewysłane teksty po nagłym zamknięciu aplikacji
  const [assets, notes, tracks] = await Promise.all([listAssets({ projectId: id }), listNotes(id), listTracks(id)])
  const files: Record<string, Uint8Array> = {}
  const list: Manifest['assets'] = []
  const missing: string[] = [] // pliki, których nie udało się odczytać: kopia powstaje bez nich, ale z ostrzeżeniem
  // nagrania i mastery z telefonu (kopie w chmurze pomijamy – to te same pliki)
  const own = p.beat_asset_id ? (await listAssets({ kind: 'beat' })).find((a) => a.id === p.beat_asset_id) ?? null : null
  for (const a of [...assets.filter((x) => x.kind !== 'beat' && !x.meta.cloud_of), ...(own && !isCatalog(own) ? [own] : [])]) {
    onStep?.(`Kompresuję nagrania (${list.length + 1})`)
    // w aplikacji na iPhonie dobry plik też ma status 0, więc liczy się kod błędu i pusty plik, nie `ok`
    const raw = await assetUrl(a).then(async (u) => { if (!u) return null; const r = await fetch(u); return r.status >= 400 ? null : r.blob() }).catch(() => null)
    if (!raw?.size) { missing.push(String(a.meta.name ?? 'nagranie')); continue }
    const rawMime = String(a.meta.mime || raw.type || 'audio/wav')
    // nagrania w kopii zawsze jako MP3 – kopia jest ok. 10× mniejsza; nieudana kompresja zostawia oryginał
    const b = /wav|wave|pcm/i.test(rawMime) ? await fileToMp3(new Blob([raw], { type: 'audio/wav' })).catch(() => raw) : raw
    const mime = b === raw ? rawMime : 'audio/mpeg'
    const file = `audio/${a.id}.${extOf(mime)}`
    files[file] = new Uint8Array(await b.arrayBuffer())
    const { local: _l, cloud_id: _c, cloud: _x, mime: _m, size: _s, ...rest } = a.meta
    const meta = isCatalog(a) || a.kind !== 'beat' ? rest : { ...rest, size: a.meta.size } // rozmiar własnego bitu: rozpoznanie duplikatu przy wczytaniu
    list.push({ id: a.id, kind: a.kind, file, mime, meta, created_at: a.created_at })
  }
  const settings: Record<string, string> = {}
  for (const k of keysOf(id)) { const v = localStorage.getItem(k); if (v != null) settings[k.replace(id, '{id}')] = v }
  for (const t of tracks) { const v = localStorage.getItem(`brd-track-base-${t.id}`); if (v) settings[`brd-track-base-${t.id}`] = v }
  const m: Manifest = {
    format: FORMAT, version: VERSION, created_at: new Date().toISOString(),
    project: { title: p.title, bpm: p.bpm, musical_key: p.musical_key, catalog_beat_id: p.catalog_beat_id ?? null, own_beat: own?.id ?? null },
    notes: notes.map((n) => ({ title: n.title, body: draftBody(n.id) ?? n.body })),
    tracks: tracks.map((t) => ({ id: t.id, name: t.name, role: t.role, gain: t.gain, pan: t.pan, muted: t.muted })),
    assets: list, settings,
  }
  files['projekt.json'] = strToU8(JSON.stringify(m, null, 1))
  onStep?.('Pakuję')
  const data = await zipAsync(files)
  return { blob: new Blob([data as BlobPart], { type: 'application/zip' }), name: `${p.title || 'BRD'} - kopia.brdproj`, missing }
}

export interface ImportResult { projectId: string; skipped: string[]; moved: string[] }
export async function importProject(file: Blob, onStep?: (t: string) => void): Promise<ImportResult> {
  onStep?.('Rozpakowuję')
  let files: Record<string, Uint8Array>
  try { files = await unzipAsync(new Uint8Array(await file.arrayBuffer())) } catch { throw new Error('To nie jest plik kopii projektu BRD Studio (.brdproj).') }
  const raw = files['projekt.json']
  if (!raw) throw new Error('To nie jest plik kopii projektu BRD Studio (.brdproj).')
  const m = JSON.parse(strFromU8(raw)) as Manifest
  if (m.format !== FORMAT || m.version > VERSION) throw new Error('Ta kopia pochodzi z nowszej wersji aplikacji – zaktualizuj BRD Studio.')
  const skipped: string[] = []
  const moved: string[] = []
  const p = await createProject(m.project.title || 'Projekt z kopii')
  // bit: z katalogu (jeśli dalej jest) albo własny z kopii
  const ownAsset = m.assets.find((a) => a.id === m.project.own_beat)
  const assetsToCopy = m.assets.filter((a) => a.id !== m.project.own_beat)
  if (m.project.catalog_beat_id && (await listCatalog().catch(() => [] as Asset[])).some((c) => c.id === m.project.catalog_beat_id)) {
    await updateProject(p.id, { catalog_beat_id: m.project.catalog_beat_id, bpm: m.project.bpm, musical_key: m.project.musical_key })
  } else if (ownAsset && files[ownAsset.file]) {
    onStep?.('Wgrywam bit')
    // ten sam bit, który już jest w „Moje bity”, nie robi kopii
    const same = (await listAssets({ kind: 'beat' })).find((a) => a.source === 'upload' && a.meta.name === ownAsset.meta.name && Number(a.meta.size ?? -1) === Number(ownAsset.meta.size ?? -2))
    const beat = same ?? await uploadAsset(new Blob([files[ownAsset.file] as BlobPart], { type: ownAsset.mime }), 'beat', null, ownAsset.meta)
    await updateProject(p.id, { beat_asset_id: beat.id, bpm: m.project.bpm, musical_key: m.project.musical_key })
  } else if (m.project.catalog_beat_id) skipped.push('bit z katalogu (już niedostępny)')
  // teksty (limit arkuszy w projekcie dalej obowiązuje; dokupione miejsca z oryginału nie przechodzą).
  // Arkusz ponad limit nie przepada: jego tekst trafia na koniec ostatniego wczytanego arkusza, jeśli się zmieści.
  let last: { id: string; title: string; body: string } | null = null
  for (const n of m.notes) {
    try {
      const x = await createNote(p.id, n.title); if (n.body) await saveNote(x.id, { body: n.body })
      last = { id: x.id, title: n.title, body: n.body ?? '' }
    } catch {
      const add = `${last?.body ? '\n\n' : ''}— ${n.title} —\n${n.body ?? ''}`
      if (last && last.body.length + add.length <= NOTE_CHARS) {
        try { await saveNote(last.id, { body: last.body + add }); last.body += add; moved.push(`„${n.title}” dopisany na końcu „${last.title}”`); continue } catch { /* niżej: pominięty */ }
      }
      skipped.push(`arkusz „${n.title}” (limit arkuszy w projekcie)`)
    }
  }
  // ścieżki (limit ścieżek dalej obowiązuje) – nowe id
  const trackMap = new Map<string, string>()
  for (const t of m.tracks) {
    try { const x: Track = await createTrack(p.id, t.role); await updateTrack(x.id, { name: t.name, gain: t.gain, pan: t.pan, muted: t.muted }); trackMap.set(t.id, x.id) }
    catch { skipped.push(`ścieżka „${t.name}”`) }
  }
  // nagrania i mastery do telefonu – nowe id; zachowujemy kolejność (daty)
  onStep?.('Zapisuję nagrania w telefonie')
  const idMap = new Map<string, string>()
  for (const a of assetsToCopy.sort((x, y) => x.created_at.localeCompare(y.created_at))) {
    if (!files[a.file]) continue
    const meta = { ...a.meta }
    if (meta.track) { const nt = trackMap.get(String(meta.track)); if (!nt) { skipped.push(`nagranie „${meta.name ?? 'bez nazwy'}” (brak ścieżki)`); continue } meta.track = nt }
    const x = await uploadAsset(new Blob([files[a.file] as BlobPart], { type: a.mime }), a.kind, p.id, meta, a.kind === 'take' ? 'record' : 'render')
    idMap.set(a.id, x.id)
  }
  // ustawienia miksu, wybrane podejścia
  for (const [k, v] of Object.entries(m.settings)) {
    if (k.startsWith('brd-track-base-')) { const nt = trackMap.get(k.slice('brd-track-base-'.length)); if (nt && idMap.has(v)) localStorage.setItem(`brd-track-base-${nt}`, idMap.get(v)!); continue }
    const key = k.replace('{id}', p.id)
    localStorage.setItem(key, k.startsWith('brd-main-take-') ? idMap.get(v) ?? v : v)
  }
  return { projectId: p.id, skipped, moved }
}
