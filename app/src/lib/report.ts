import { Capacitor } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import { supabase } from './supabase'
import { OfflineError } from './api'
import { PurchaseCancelled } from './store'

// Raporty błędów do własnej bazy (bez zewnętrznych usług i bez danych konta).
// Wysyłamy treść błędu, fragment stosu, wersję aplikacji i systemu oraz ekran (z identyfikatorami zamienionymi na „:id”).

const MAX_PER_SESSION = 20
let sent = 0
const seen = new Set<string>()
let info: Promise<{ app: string; os: string }> | null = null

function meta() {
  info ??= (async () => {
    if (!Capacitor.isNativePlatform()) return { app: 'web', os: '' }
    const [a, d] = await Promise.all([CapApp.getInfo().catch(() => null), import('@capacitor/device').then(({ Device }) => Device.getInfo()).catch(() => null)])
    return { app: a ? `${a.version} (${a.build})` : '', os: d?.osVersion ?? '' }
  })()
  return info
}

// usuwa z tekstu rzeczy, które mogłyby wskazać osobę albo projekt
export function scrub(s: string): string {
  return s
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/https?:\/\/[^\s)]+/g, (u) => { try { return new URL(u).pathname } catch { return '<url>' } })
}

export function reportError(kind: string, err: unknown) {
  try {
    if (!supabase || sent >= MAX_PER_SESSION) return
    const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : JSON.stringify(err) ?? String(err))
    // brak sieci i anulowanie przez użytkownika to nie awarie
    if (e.name === 'AbortError' || err instanceof OfflineError || err instanceof PurchaseCancelled) return
    const message = scrub(`${e.name}: ${e.message}`)
    if (seen.has(message)) return
    seen.add(message); sent++
    const screen = scrub(location.hash.replace(/^#/, '') || '/')
    void meta().then(({ app, os }) => supabase!.rpc('report_client_error', {
      p_platform: Capacitor.getPlatform(), p_app_version: app, p_os_version: os, p_screen: screen, p_kind: kind, p_message: message, p_stack: scrub(e.stack ?? ''),
    })).catch(() => { /* raport nie może sam wywołać błędu */ })
  } catch { /* j.w. */ }
}

export function installErrorReporting() {
  window.addEventListener('error', (ev) => reportError('error', ev.error ?? ev.message))
  window.addEventListener('unhandledrejection', (ev) => reportError('promise', ev.reason))
}
