// Darmowy utwór: na Androidzie 10+ inne aplikacje (nagrywanie ekranu) nie nagrają dźwięku BRD Studio.
import { Capacitor, registerPlugin } from '@capacitor/core'

const AudioGuard = registerPlugin<{ setBlocked(o: { blocked: boolean }): Promise<void> }>('AudioGuard')
export function blockAudioCapture(blocked: boolean) {
  if (Capacitor.getPlatform() === 'android') void AudioGuard.setBlocked({ blocked }).catch(() => undefined)
}
