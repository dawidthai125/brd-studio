// Podpis Google w powiadomieniach Pub/Sub push (token OIDC w nagłówku Authorization).
// Kontrole: podpis RS256 kluczami Google, issuer, audience, e-mail konta usługi, email_verified, ważność.
// Powód odrzucenia trafia do logu jako krótki kod; sam token nigdy.
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'npm:jose@6.3.1'

const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs'
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
const CLOCK_SKEW_S = 30

export type OidcConfig = { audience: string; email: string }
// ok: token poprawny; rejected: token zły lub go brak; unavailable: nie da się teraz ocenić (np. brak kluczy Google).
export type OidcResult = { status: 'ok' } | { status: 'rejected' | 'unavailable'; reason: string }

export const googleKeys = (url = GOOGLE_JWKS): JWTVerifyGetKey =>
  createRemoteJWKSet(new URL(url), { timeoutDuration: 5000 })

export async function verifyGooglePush(authorization: string | null, cfg: OidcConfig, keys: JWTVerifyGetKey): Promise<OidcResult> {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? '')?.[1]
  if (!token) return { status: 'rejected', reason: 'missing' }
  try {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ['RS256'], issuer: ISSUERS, audience: cfg.audience,
      clockTolerance: CLOCK_SKEW_S, requiredClaims: ['exp', 'iat', 'email'],
    })
    if (payload.email !== cfg.email || payload.email_verified !== true) return { status: 'rejected', reason: 'email' }
    return { status: 'ok' }
  } catch (e) {
    // Tylko te błędy przesądzają, że token jest zły. Każdy inny (sieć, limit czasu, zła odpowiedź z kluczami) = ponowienie.
    if (e instanceof errors.JWTExpired) return { status: 'rejected', reason: 'expired' }
    if (e instanceof errors.JWTClaimValidationFailed) return { status: 'rejected', reason: `claim_${e.claim}` }
    if (e instanceof errors.JWSSignatureVerificationFailed) return { status: 'rejected', reason: 'signature' }
    if (e instanceof errors.JWKSNoMatchingKey) return { status: 'rejected', reason: 'unknown_key' }
    if (e instanceof errors.JOSEAlgNotAllowed) return { status: 'rejected', reason: 'alg' }
    if (e instanceof errors.JWSInvalid || e instanceof errors.JWTInvalid) return { status: 'rejected', reason: 'format' }
    return { status: 'unavailable', reason: e instanceof errors.JOSEError ? e.code : 'network' }
  }
}
