// Darmowy utwór: dźwięku BRD Studio nie da się nagrać nagrywarką ekranu.
// Android 10+ blokuje zwykłe nagrywarki. Android 15+ i iOS zgłaszają nagrywanie ekranu (AudioGuardPlugin), a aplikacja wtedy milknie.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

const AudioGuard = registerPlugin<{
  setBlocked(o: { blocked: boolean }): Promise<void>
  addListener(event: 'recording', fn: (e: { active: boolean }) => void): Promise<PluginListenerHandle>
}>('AudioGuard')
const native = Capacitor.isNativePlatform()

export function blockAudioCapture(blocked: boolean) {
  if (native) void AudioGuard.setBlocked({ blocked }).catch(() => undefined)
}

// Woła fn przy każdej zmianie: true = ekran jest nagrywany, a dźwięk wyciszony.
export function onScreenRecording(fn: (active: boolean) => void): () => void {
  if (!native) return () => undefined
  const handle = AudioGuard.addListener('recording', (e) => fn(e.active))
  return () => { void handle.then((h) => h.remove()).catch(() => undefined) }
}
