// Opisy stylów dla ACE-Step (sprawdzone w testach 3.12.2026) i podpis zadań dla workera GPU.

export const STYLES: Record<string, string> = {
  'Boom bap': 'Warm dusty boom bap hip-hop instrumental, punchy kick and crisp snare with light swing, steady 1/8 hi-hats, vinyl texture, melancholic felt piano loop with soft string pad, warm melodic bass following the chords.',
  'Trap': 'Dark hard trap instrumental, heavy distorted 808 bass with short glides, sharp clap on 2 and 4, fast 1/16 hi-hats with triplet rolls, hard quantized, eerie bell melody with dark pads.',
  'Drill': 'UK drill instrumental, sliding 808 bass with long glides, syncopated drill hi-hats and off-beat snares, sparse kick, ominous choir pad and staccato strings, cold tense street mood.',
  'Melodyjny': 'Melodic emotional trap instrumental, clean electric guitar arpeggio with soft chorus, airy pads, deep smooth 808, bouncy hi-hats with occasional rolls, snappy snare, nostalgic night-drive mood.',
  'Lo-fi': 'Lo-fi hip-hop instrumental, soft dusty drums with lazy swing, mellow Rhodes chords, warm tape saturation, vinyl crackle, round soft bass, relaxed late-night mood.',
  'Orkiestrowy': 'Dark cinematic orchestral hip-hop instrumental, hard boom bap drums with a heavy punchy kick and cracking snare, epic horn section, timpani hits, staccato strings, tense street rap mood.',
  'Hyperpop': 'Hyperpop hip-hop instrumental, bright detuned supersaw synths, glitchy percussion, punchy distorted 808, sparkling arpeggios, energetic and playful.',
  'Old school': 'Old school 90s hip-hop instrumental, hard sampled breakbeat drums, jazzy horn stabs, upright bass line, scratchy vinyl texture, head-nodding groove.',
}
const MINOR_KEYS = ['A minor', 'D minor', 'E minor', 'F minor', 'G minor', 'C minor', 'C# minor', 'B minor']
const MAJOR_KEYS = ['C major', 'F major', 'G major', 'D major', 'A major', 'E major', 'Bb major', 'Eb major']

export interface BeatInput { prompt: string; style: string; bpm: number; minor: boolean; seconds: number; project_id?: string | null }

export function validate(b: Record<string, unknown>): BeatInput | string {
  const prompt = typeof b.prompt === 'string' ? b.prompt.replace(/[\u0000-\u001f<>{}\[\]]/g, ' ').trim().slice(0, 300) : ''
  const style = typeof b.style === 'string' && STYLES[b.style] ? b.style : null
  const bpm = Number(b.bpm), seconds = Number(b.seconds)
  if (!style) return 'style'
  if (!Number.isInteger(bpm) || bpm < 60 || bpm > 180) return 'bpm'
  if (![90, 150, 180].includes(seconds)) return 'seconds'
  const project_id = typeof b.project_id === 'string' && /^[0-9a-f-]{36}$/i.test(b.project_id) ? b.project_id : null
  return { prompt, style, bpm, minor: b.minor !== false, seconds, project_id }
}

export function caption(i: BeatInput): { caption: string; key: string } {
  const keys = i.minor ? MINOR_KEYS : MAJOR_KEYS
  const key = keys[Math.floor(Math.random() * keys.length)]
  const mood = i.minor ? 'Dark minor key, no major chords, minor scale melody.' : 'Bright major key, uplifting melody.'
  const user = i.prompt ? ` Mood and details: ${i.prompt}.` : ''
  return {
    key,
    caption: `${STYLES[i.style]}${user} ${mood} ${i.bpm} BPM. Short intro, main loop, one 4 to 8 bar breakdown, then the return with an added layer, no long silences or fade-outs. Instrumental hip-hop only. No vocals, no singing, no rap, no speech, no vocal chops. Leave space for a vocalist.`,
  }
}

// Token zwrotny dla workera: HMAC(job_id) kluczem serwera. Worker nie zna żadnego sekretu bazy.
async function hmacKey() {
  const raw = new TextEncoder().encode(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')! + ':brd-worker-v1')
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}
export async function jobToken(jobId: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(), new TextEncoder().encode(jobId))
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export async function checkToken(jobId: string, token: string): Promise<boolean> {
  const good = await jobToken(jobId)
  if (good.length !== token.length) return false
  let d = 0; for (let i = 0; i < good.length; i++) d |= good.charCodeAt(i) ^ token.charCodeAt(i)
  return d === 0
}
