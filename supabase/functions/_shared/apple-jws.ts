// Weryfikacja podpisów JWS z App Store (StoreKit 2, App Store Server Notifications v2) na WebCrypto.
// Zastępuje SignedDataVerifier z @apple/app-store-server-library: edge-runtime nie ma pełnego node:crypto.X509Certificate
// (brak toString/raw), więc biblioteka odrzucała każdy podpis. Kontrole jak w bibliotece (tryb bez OCSP):
// łańcuch leaf → intermediate → Apple Root CA G3, rozszerzenia Apple, ważność certyfikatów w dacie podpisu,
// podpis ES256, zgodność bundleId / appAppleId / środowiska.
import * as x509 from 'npm:@peculiar/x509@1.12.3'

const LEAF_OID = '1.2.840.113635.100.6.11.1'
const INTERMEDIATE_OID = '1.2.840.113635.100.6.2.1'
const MAX_SKEW = 60_000

export type AppleEnv = 'Production' | 'Sandbox'
export class AppleJwsError extends Error {}

const b64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), (c) => c.charCodeAt(0))
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const validAt = (c: x509.X509Certificate, d: Date) =>
  c.notBefore.getTime() <= d.getTime() + MAX_SKEW && c.notAfter.getTime() >= d.getTime() - MAX_SKEW

async function verifyJws(jws: string, root: x509.X509Certificate, dateOf: (p: Record<string, unknown>) => number | undefined) {
  const parts = jws.split('.')
  if (parts.length !== 3) throw new AppleJwsError('format')
  const header = JSON.parse(new TextDecoder().decode(b64u(parts[0])))
  const payload = JSON.parse(new TextDecoder().decode(b64u(parts[1]))) as Record<string, unknown>
  if (header.alg !== 'ES256' || !Array.isArray(header.x5c) || header.x5c.length !== 3) throw new AppleJwsError('header')
  const [leaf, inter] = (header.x5c as string[]).slice(0, 2).map((c) => new x509.X509Certificate(b64(c)))

  const when = new Date(dateOf(payload) ?? Date.now())
  const ok =
    inter.issuer === root.subject && await inter.verify({ publicKey: root.publicKey, signatureOnly: true }) &&
    leaf.issuer === inter.subject && await leaf.verify({ publicKey: inter.publicKey, signatureOnly: true }) &&
    !!inter.getExtension(x509.BasicConstraintsExtension)?.ca &&
    !!leaf.getExtension(LEAF_OID) && !!inter.getExtension(INTERMEDIATE_OID) &&
    validAt(leaf, when) && validAt(inter, when) && validAt(root, when)
  if (!ok) throw new AppleJwsError('chain')

  const key = await crypto.subtle.importKey('spki', leaf.publicKey.rawData, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  const signed = new TextEncoder().encode(parts[0] + '.' + parts[1])
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64u(parts[2]), signed)) throw new AppleJwsError('signature')
  return payload
}

export class AppleVerifier {
  #root: x509.X509Certificate
  constructor(rootDer: Uint8Array, private env: AppleEnv, private bundleId: string, private appAppleId?: number) {
    this.#root = new x509.X509Certificate(rootDer)
    if (env === 'Production' && !appAppleId) throw new AppleJwsError('app_apple_id_required')
  }
  async transaction<T = Record<string, unknown>>(jws: string): Promise<T> {
    const p = await verifyJws(jws, this.#root, (x) => x.signedDate as number)
    if (p.bundleId !== this.bundleId) throw new AppleJwsError('bundle')
    if (p.environment !== this.env) throw new AppleJwsError('environment')
    return p as T
  }
  async notification<T = Record<string, unknown>>(jws: string): Promise<T> {
    const p = await verifyJws(jws, this.#root, (x) => x.signedDate as number)
    const d = (p.data ?? p.summary ?? p.externalPurchaseToken) as Record<string, unknown> | undefined
    const bundle = d?.bundleId, env = d?.environment, app = d?.appAppleId
    if (bundle !== this.bundleId) throw new AppleJwsError('bundle')
    if (env !== this.env) throw new AppleJwsError('environment')
    if (this.env === 'Production' && app !== this.appAppleId) throw new AppleJwsError('app_apple_id')
    return p as T
  }
}

