import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Adres i klucz tylko ze zmiennych środowiskowych (.env poza repo / sekrety CI).
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

// Zmiana serwera (np. przeniesienie bazy) zmienia domyślny klucz sesji supabase-js („sb-<host>-auth-token”).
// Przenosimy zapisaną sesję pod nowy klucz, żeby użytkownik nie musiał logować się ponownie.
function carrySession(target: string) {
  try {
    if (localStorage.getItem(target)) return
    const old = Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k) && k !== target)
    if (!old) return
    localStorage.setItem(target, localStorage.getItem(old)!)
    localStorage.removeItem(old)
  } catch { /* brak localStorage – nic do przeniesienia */ }
}
const storageKey = url ? `sb-${new URL(url).hostname.split('.')[0]}-auth-token` : undefined
if (storageKey) carrySession(storageKey)

export const supabase: SupabaseClient | null =
  url && key ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey } }) : null

// Token wydany przez poprzedni serwer ma „iss” z innym adresem – trzeba go odświeżyć na nowym serwerze (refresh token jest w bazie).
// Supabase Cloud wpisuje „<adres>/auth/v1”, self-hosted sam „<adres>”, więc porównujemy początek.
const BASE = url ? url.replace(/\/$/, '') : ''
export const fromThisServer = (iss: string | null) => !!iss && (iss === BASE || iss.startsWith(`${BASE}/`))

// Bez kluczy aplikacja działa w trybie demo: dane lokalnie, płatności i generacja symulowane.
export const DEMO = !supabase

// Generator bitów z opisu: na razie wyłączony (decyzja Dawida 4.12.2026). Włączenie: VITE_BEAT_GEN=on przy budowie.
export const BEAT_GEN = import.meta.env.VITE_BEAT_GEN === 'on'
