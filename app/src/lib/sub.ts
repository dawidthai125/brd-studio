// Wybór wiersza subskrypcji. Konto może mieć kilka (np. wygasły miesięczny i ważny roczny),
// a powiadomienie ze sklepu odświeża też stare wiersze – dlatego najnowszy nie znaczy ważny.
export type SubRow = { status: string; trial_ends_at: string | null; current_period_end: string | null; auto_renew: boolean | null; plan: string | null }

export const subUntil = (r: SubRow) => r.current_period_end ?? r.trial_ends_at
export function subValid(r: SubRow, now = Date.now()): boolean {
  const until = subUntil(r)
  return ['trial', 'active', 'grace'].includes(r.status) && !!until && new Date(until).getTime() > now
}
// Ważna przed nieważną, opłacona przed próbną, roczna przed miesięczną (jak plan_of na serwerze), potem ta z dalszą datą.
// Bez ważnej zostaje pierwsza z listy, czyli ostatnio zmieniona.
export function pickSub(rows: SubRow[], now = Date.now()): SubRow | null {
  const end = (r: SubRow) => new Date(subUntil(r)!).getTime()
  const best = rows.filter((r) => subValid(r, now)).sort((a, b) =>
    Number(a.status === 'trial') - Number(b.status === 'trial')
    || Number(b.plan === 'yearly') - Number(a.plan === 'yearly')
    || end(b) - end(a))[0]
  return best ?? rows[0] ?? null
}
