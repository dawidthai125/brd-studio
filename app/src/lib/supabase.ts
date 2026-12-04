import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Adres i klucz tylko ze zmiennych środowiskowych (.env poza repo / sekrety CI).
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

export const supabase: SupabaseClient | null =
  url && key ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) : null

// Bez kluczy aplikacja działa w trybie demo: dane lokalnie, płatności i generacja symulowane.
export const DEMO = !supabase

// Generator bitów z opisu: na razie wyłączony (decyzja Dawida 4.12.2026). Włączenie: VITE_BEAT_GEN=on przy budowie.
export const BEAT_GEN = import.meta.env.VITE_BEAT_GEN === 'on'
