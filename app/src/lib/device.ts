// Identyfikator telefonu do darmowego utworu: jeden utwór na telefon, także po ponownej instalacji aplikacji.
// Serwer zapisuje tylko skrót. Android: ANDROID_ID (zmienia się dopiero po przywróceniu ustawień fabrycznych).
// iOS: identyfikator od Apple znika razem z aplikacją, więc własny, losowy trzymamy w pęku kluczy.
import { Capacitor } from '@capacitor/core'

const KEY = 'brd-studio-device'

export async function deviceId(): Promise<string> {
  const platform = Capacitor.getPlatform()
  if (platform === 'android') {
    const { Device } = await import('@capacitor/device')
    return `android:${(await Device.getId()).identifier}`
  }
  if (platform === 'ios') {
    const { SecureStoragePlugin } = await import('capacitor-secure-storage-plugin')
    try { const { value } = await SecureStoragePlugin.get({ key: KEY }); if (value) return `ios:${value}` }
    catch (e) {
      // Tylko „nie ma takiego wpisu” oznacza nowy telefon. Inny błąd (np. zablokowany ekran) nie może wydać nowego numeru.
      if (!/does not exist/i.test(String((e as Error)?.message))) throw new Error('Nie udało się odczytać pamięci telefonu. Odblokuj telefon i spróbuj ponownie.')
    }
    const id = crypto.randomUUID()
    await SecureStoragePlugin.set({ key: KEY, value: id })
    return `ios:${id}`
  }
  throw new Error('bad_device')
}
