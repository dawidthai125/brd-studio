// Natywne logowanie przez Apple (iOS) i Google (Android, iOS).
// Telefon zwraca token tożsamości (id_token), a Supabase go sprawdza (signInWithIdToken) – bez przeglądarki i przekierowań.
// Identyfikatory klientów Google przychodzą ze zmiennych środowiskowych builda (nie z kodu).
import { Capacitor } from '@capacitor/core'
import { SocialLogin } from '@capgo/capacitor-social-login'
import type { SupabaseClient } from '@supabase/supabase-js'

const PLATFORM = Capacitor.getPlatform()
const GOOGLE_WEB = import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID as string | undefined
const GOOGLE_IOS = import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID as string | undefined

// Apple tylko na iPhonie/iPadzie (na Androidzie wymagałoby osobnej usługi Apple i serwera przekierowań).
export const APPLE_AVAILABLE = PLATFORM === 'ios'
export const GOOGLE_AVAILABLE = (PLATFORM === 'android' && !!GOOGLE_WEB) || (PLATFORM === 'ios' && !!GOOGLE_IOS && !!GOOGLE_WEB)

let ready: Promise<void> | null = null
function init() {
  ready ??= SocialLogin.initialize({
    ...(APPLE_AVAILABLE ? { apple: { clientId: 'pl.brdstudio.app' } } : {}),
    ...(GOOGLE_AVAILABLE
      ? { google: PLATFORM === 'ios'
          ? { iOSClientId: GOOGLE_IOS, iOSServerClientId: GOOGLE_WEB, mode: 'online' as const }
          : { webClientId: GOOGLE_WEB, mode: 'online' as const } }
      : {}),
  }).catch((e) => { ready = null; throw e })
  return ready
}

// Losowy nonce: do dostawcy idzie jego skrót SHA-256, do Supabase surowa wartość (Supabase porównuje skróty).
async function nonces() {
  const raw = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('')
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  return { raw, hashed: Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('') }
}

const cancelled = (e: unknown) => /cancel|anul|1001|12501|canceled/i.test(String((e as Error)?.message ?? e))

export class LoginCancelled extends Error {}

export async function nativeSignIn(supabase: SupabaseClient, provider: 'apple' | 'google') {
  if (provider === 'apple' && !APPLE_AVAILABLE) throw new Error('Logowanie przez Apple działa na iPhonie i iPadzie.')
  if (provider === 'google' && !GOOGLE_AVAILABLE) throw new Error('Logowanie przez Google nie jest jeszcze dostępne w tej wersji.')
  await init()
  const { raw, hashed } = await nonces()
  let idToken: string | null | undefined
  let fullName: string | undefined
  try {
    if (provider === 'apple') {
      const r = await SocialLogin.login({ provider: 'apple', options: { scopes: ['email', 'name'], nonce: hashed } })
      const res = r.result as { idToken?: string | null; profile?: { givenName?: string | null; familyName?: string | null } }
      idToken = res.idToken
      fullName = [res.profile?.givenName, res.profile?.familyName].filter(Boolean).join(' ') || undefined
    } else {
      const r = await SocialLogin.login({ provider: 'google', options: { nonce: hashed } })
      idToken = (r.result as { idToken?: string | null }).idToken
    }
  } catch (e) {
    if (cancelled(e)) throw new LoginCancelled()
    throw e
  }
  if (!idToken) throw new Error('Nie udało się pobrać tokenu logowania. Spróbuj ponownie.')
  const { error } = await supabase.auth.signInWithIdToken({ provider, token: idToken, nonce: raw })
  if (error) throw error
  // Apple podaje imię tylko przy pierwszym logowaniu – zapisujemy je w profilu konta.
  if (fullName) await supabase.auth.updateUser({ data: { full_name: fullName } }).catch(() => undefined)
}

// Usuwanie konta (Apple 5.1.1(v)): świeży kod autoryzacji z Apple, żeby serwer mógł unieważnić logowanie przez Apple
// (wymiana kodu na token i /auth/revoke). W trybie domyślnym wtyczki kod przychodzi w accessToken.token.
export async function appleAuthCode(): Promise<string> {
  if (!APPLE_AVAILABLE) throw new Error('Logowanie przez Apple działa na iPhonie i iPadzie.')
  await init()
  try {
    const r = await SocialLogin.login({ provider: 'apple', options: { scopes: [] } })
    const res = r.result as { accessToken?: { token?: string } | null; authorizationCode?: string }
    const code = res.authorizationCode ?? res.accessToken?.token
    if (!code) throw new Error('Apple nie zwrócił kodu potwierdzenia. Spróbuj ponownie.')
    return code
  } catch (e) {
    if (cancelled(e)) throw new LoginCancelled()
    throw e
  }
}
