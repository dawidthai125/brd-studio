// Dziury w wejściu mikrofonu: przy włączonej systemowej nagrywarce ekranu (S23, Android 15+) system potrafi
// podać ok. 39 ms samych zer w środku nagrania. Prawdziwy mikrofon zawsze ma choć szum, więc ciąg zer
// otoczony sygnałem to zgubione próbki. Tych próbek nie da się odzyskać – wypełniamy dziurę odbiciem
// sąsiednich fragmentów (płynnie z obu stron), żeby zamiast urwania i trzasku było ciągłe brzmienie.
const ZERO = 2e-5 // poniżej 1 LSB 16 bitów
const MIN_S = 0.005
const MAX_S = 0.25

export function fillDropouts(x: Float32Array, sr: number): number {
  const min = Math.round(sr * MIN_S), max = Math.round(sr * MAX_S)
  let filled = 0
  // Szukamy tylko między pierwszym a ostatnim niezerowym fragmentem: cisza na brzegach to start/koniec wejścia.
  let first = 0; while (first < x.length && Math.abs(x[first]) < ZERO) first++
  let last = x.length - 1; while (last > first && Math.abs(x[last]) < ZERO) last--
  let i = first
  while (i < last) {
    if (Math.abs(x[i]) >= ZERO) { i++; continue }
    let e = i; while (e < last && Math.abs(x[e]) < ZERO) e++
    const L = e - i
    if (L >= min && L <= max) { fill(x, i, e); filled++ }
    i = e
  }
  return filled
}

function fill(x: Float32Array, s: number, e: number) {
  const L = e - s
  for (let k = 0; k < L; k++) {
    const w = 0.5 - 0.5 * Math.cos((Math.PI * (k + 0.5)) / L) // 0 przy początku dziury, 1 przy końcu
    const bi = s - 1 - k, ai = e + (L - 1 - k)
    const before = bi >= 0 ? x[bi] : 0
    const after = ai < x.length ? x[ai] : 0
    x[s + k] = (1 - w) * before + w * after
  }
}
