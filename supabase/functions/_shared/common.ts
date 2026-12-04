// Wspólne dla Edge Functions BRD Studio. Klucze tylko ze zmiennych środowiskowych Supabase.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

export function admin(): SupabaseClient {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  return createClient(Deno.env.get('SUPABASE_URL')!, key, { auth: { persistSession: false } })
}

// Zwraca zalogowanego użytkownika z nagłówka Authorization albo null.
export async function userFrom(req: Request) {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return null
  const { data, error } = await admin().auth.getUser(token)
  return error ? null : data.user
}

export async function subscriptionActive(db: SupabaseClient, uid: string): Promise<boolean> {
  const { data, error } = await db.rpc('subscription_active', { p_owner: uid })
  if (error) throw error
  return data === true
}

export function handler(fn: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
    try { return await fn(req) } catch (e) {
      console.error(e)
      return json({ error: 'server_error' }, 500)
    }
  }
}
