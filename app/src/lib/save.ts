import { Capacitor, registerPlugin } from '@capacitor/core'

// Własna wtyczka Androida (DownloadsPlugin.java): zapis do Pobranych/BRD Studio przez MediaStore.
const Downloads = registerPlugin<{ save(o: { path: string; name: string; mime: string }): Promise<{ uri: string }> }>('Downloads')

// Zapis pliku z aplikacji (eksport miksu, pobranie mastera).
// W przeglądarce: zwykłe pobieranie. W aplikacji (Android/iOS) WebView ignoruje <a download> z adresem blob:,
// więc plik zapisujemy w pamięci podręcznej aplikacji i otwieramy systemowe „Udostępnij”
// (Zapisz w Plikach / na Dysku, wyślij w komunikatorze itd.).
export type SaveResult = 'downloaded' | 'shared' | 'cancelled'

const CHUNK = 3 * 1024 * 1024 // zapis kawałkami, żeby nie przesyłać przez most kilkudziesięciu MB naraz

const toBase64 = (b: Blob) => new Promise<string>((res, rej) => {
  const r = new FileReader()
  r.onload = () => res(String(r.result).slice(String(r.result).indexOf(',') + 1))
  r.onerror = () => rej(r.error)
  r.readAsDataURL(b)
})

// Zapis w pamięci telefonu: Android – Pobrane/BRD Studio (gdy system nie pozwoli: Dokumenty/BRD Studio),
// iOS – Pliki → Na moim iPhonie → BRD Studio. Zwraca opis miejsca dla użytkownika.
export async function saveToDevice(blob: Blob, name: string): Promise<string> {
  const safe = name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'BRD'
  if (!Capacitor.isNativePlatform()) { await saveFile(blob, safe); return 'Pobrane' }
  const { Filesystem, Directory } = await import('@capacitor/filesystem')
  const write = async (path: string, directory: (typeof Directory)[keyof typeof Directory]) => {
    await Filesystem.writeFile({ path, directory, recursive: true, data: await toBase64(blob.slice(0, CHUNK)) })
    for (let o = CHUNK; o < blob.size; o += CHUNK) await Filesystem.appendFile({ path, directory, data: await toBase64(blob.slice(o, o + CHUNK)) })
  }
  if (Capacitor.getPlatform() === 'ios') { await write(safe, Directory.Documents); return 'Pliki → Na moim iPhonie → BRD Studio' }
  // Android 10+: przez MediaStore do Pobranych (bez uprawnień do plików); plik najpierw w pamięci podręcznej.
  try {
    const tmp = `pobrane/${safe}`
    await write(tmp, Directory.Cache)
    const { uri } = await Filesystem.getUri({ path: tmp, directory: Directory.Cache })
    // MediaStore dopisuje końcówkę typu (np. „.brdproj.zip” dla application/zip) – dla .brdproj podajemy typ ogólny, nazwa zostaje.
    const mime = /\.brdproj$/i.test(safe) ? 'application/octet-stream' : blob.type || 'application/octet-stream'
    await Downloads.save({ path: uri, name: safe, mime })
    return 'Pobrane → BRD Studio'
  } catch {
    await write(`BRD Studio/${safe}`, Directory.Documents); return 'Dokumenty → BRD Studio'
  }
}

export async function saveFile(blob: Blob, name: string): Promise<SaveResult> {
  const safe = name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'BRD.wav'
  if (!Capacitor.isNativePlatform()) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = safe; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
    return 'downloaded'
  }
  const { Filesystem, Directory } = await import('@capacitor/filesystem')
  const { Share } = await import('@capacitor/share')
  const path = `eksport/${safe}`
  await Filesystem.writeFile({ path, directory: Directory.Cache, recursive: true, data: await toBase64(blob.slice(0, CHUNK)) })
  for (let o = CHUNK; o < blob.size; o += CHUNK) {
    await Filesystem.appendFile({ path, directory: Directory.Cache, data: await toBase64(blob.slice(o, o + CHUNK)) })
  }
  const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache })
  try {
    await Share.share({ title: safe, files: [uri], dialogTitle: 'Zapisz lub wyślij plik' })
    return 'shared'
  } catch (e) {
    if (/cancel/i.test(e instanceof Error ? e.message : String(e))) return 'cancelled'
    throw e
  }
}
