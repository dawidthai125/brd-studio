// Szkice tekstów: każda zmiana trafia od razu do pamięci telefonu i znika dopiero po udanym zapisie na serwerze.
// Dawniej tekst wpisany bez internetu był tylko w pamięci ekranu i przepadał po wyjściu z projektu.
const KEY = 'brd-tekst-szkic:'
export interface Draft { body: string; base: string; check?: boolean; at?: number } // at = kolejność zmian (czas); base = treść na serwerze, od której zaczęło się pisanie; check = przed wysyłką porównaj z serwerem
const read = (id: string): Draft | null => {
  try { const d = JSON.parse(localStorage.getItem(KEY + id) ?? 'null') as Draft | null; return typeof d?.body === 'string' && typeof d.base === 'string' ? d : null } catch { return null }
}
// Czas zawsze rośnie, także po cofnięciu zegara: po nim widać, która kopia szkicu jest nowsza.
let last = 0
const stamp = () => (last = Math.max(Date.now(), last + 1))
// Kopia z pliku (lib/local.ts) po starcie aplikacji. localStorage trafia na dysk z opóźnieniem, więc po nagłym zamknięciu
// może mieć starszy szkic albo szkic już wysłany (done) – wtedy liczy się plik.
export function syncDraft(id: string, f: DraftFile) {
  last = Math.max(last, f.at)
  const d = read(id); last = Math.max(last, d?.at ?? 0)
  if (d && (d.at ?? 0) >= f.at) return
  if (f.done) { localStorage.removeItem(KEY + id); return }
  try { localStorage.setItem(KEY + id, JSON.stringify({ body: f.body, base: f.base, check: f.check, at: f.at })) } catch { /* pełna pamięć */ }
}
export type DraftFile = { at: number } & ({ done: true } | { done?: undefined; body: string; base: string; check?: boolean })
export const draftBody = (id: string) => read(id)?.body ?? null
export const clearDrafts = () => Object.keys(localStorage).filter((k) => k.startsWith(KEY)).forEach((k) => localStorage.removeItem(k))

export interface DraftIo {
  load: (id: string) => Promise<string | null> // treść na serwerze; null = arkusza już nie ma
  save: (id: string, body: string) => Promise<void>
  max: number
  persist?: (id: string, f: DraftFile) => void // trwała kopia w pliku
  merged: (id: string, body: string) => void // tekst zmieniony też na innym urządzeniu: połączona treść do pokazania
}
export class Drafts {
  private mem = new Map<string, Draft>()
  private known = new Map<string, string>() // ostatnia treść potwierdzona przez serwer
  private busy = new Map<string, Promise<void>>()
  private io: DraftIo
  constructor(io: DraftIo) { this.io = io }
  private put(id: string, v: Draft) {
    const d = { ...v, at: stamp() }; this.mem.set(id, d); this.io.persist?.(id, d)
    try { localStorage.setItem(KEY + id, JSON.stringify(d)) } catch { /* pełna pamięć: zostaje w pamięci ekranu */ }
  }
  drop(id: string) { this.mem.delete(id); localStorage.removeItem(KEY + id); this.io.persist?.(id, { done: true, at: stamp() }) }
  edit(id: string, body: string, shown: string) {
    const d = this.mem.get(id)
    this.put(id, { body, base: d?.base ?? this.known.get(id) ?? shown, check: d?.check })
  }
  // Szkic z poprzedniego otwarcia projektu; zwraca jego treść.
  restore(id: string): string | null {
    const had = this.mem.get(id); if (had) return had.body
    const d = read(id); if (!d) return null
    this.mem.set(id, { ...d, check: true })
    return d.body
  }
  pending() { return [...this.mem.keys()] }
  // Zapisy jednego arkusza idą po kolei, zawsze z najnowszą treścią. Błąd zostawia szkic i jest rzucany dalej.
  flush(id: string): Promise<void> {
    const b = this.busy.get(id); if (b) return b
    const p = this.run(id).finally(() => this.busy.delete(id))
    this.busy.set(id, p)
    return p
  }
  private async run(id: string) {
    for (let d = this.mem.get(id); d; d = this.mem.get(id)) {
      try {
        if (d.check) {
          const now = await this.io.load(id)
          if (now == null) { this.drop(id); return }
          const cur = this.mem.get(id); if (!cur) return
          if (now !== cur.base && now !== cur.body) {
            const both = `${now}\n\n— wpisane na tym telefonie —\n${cur.body}`
            if (both.length <= this.io.max) { this.put(id, { body: both, base: now }); this.io.merged(id, both); continue }
          }
          this.put(id, { body: cur.body, base: now }); continue
        }
        const { body } = d
        await this.io.save(id, body)
        this.known.set(id, body)
        const cur = this.mem.get(id); if (!cur) return
        if (cur.body === body) { this.drop(id); return }
        this.put(id, { body: cur.body, base: body })
      } catch (e) {
        const cur = this.mem.get(id); if (cur) this.put(id, { ...cur, check: true })
        throw e
      }
    }
  }
}
