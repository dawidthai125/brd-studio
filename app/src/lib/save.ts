import { Capacitor } from '@capacitor/core'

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
