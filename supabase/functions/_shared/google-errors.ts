// Podział błędów przy powiadomieniach Google Play: trwały = ponawianie nic nie da, każdy inny = Google ma ponowić.
export class GoogleApiError extends Error {
  constructor(readonly status: number, detail: string) { super(`google_api_${status}: ${detail}`) }
}

// Token zakupu niepoprawny (400), nieznany (404) albo wygasły dawno temu (410).
// 401 i 403 to kłopot z naszym dostępem do Google, więc po naprawie powiadomienie ma wrócić.
export const purchaseGone = (e: unknown) => e instanceof GoogleApiError && [400, 404, 410].includes(e.status)

const DB_CODES = ['23503', '22P02'] // konto usunięte; identyfikator konta nie jest UUID
const DB_MESSAGES = ['subscription_owned_by_other_account', 'transaction_revoked']

export function isPermanent(e: unknown): boolean {
  if (purchaseGone(e)) return true
  const { code = '', message = '' } = (e ?? {}) as { code?: string; message?: string }
  return message === 'owner_unknown' || DB_CODES.includes(code) || DB_MESSAGES.some((m) => message.includes(m))
}
