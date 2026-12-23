import { Capacitor } from '@capacitor/core'

// Prośba o ocenę w sklepie: po drugim udanym zapisie pliku albo masterze, potem najwcześniej po 120 dniach.
// System (iOS/Android) i tak sam decyduje, czy okno się pokaże, i nie mówi, czy ktoś ocenił.
const COUNT = 'brd.review.wins', LAST = 'brd.review.last'
const GAP_MS = 120 * 24 * 3600 * 1000

export function reviewMoment() {
  if (!Capacitor.isNativePlatform()) return
  try {
    const wins = Number(localStorage.getItem(COUNT) || 0) + 1
    localStorage.setItem(COUNT, String(wins))
    const last = Number(localStorage.getItem(LAST) || 0)
    if (wins < 2 || Date.now() - last < GAP_MS) return
    localStorage.setItem(LAST, String(Date.now()))
    // chwila przerwy, żeby okno nie zasłoniło komunikatu o sukcesie
    setTimeout(() => { void import('@capacitor-community/in-app-review').then(({ InAppReview }) => InAppReview.requestReview()).catch(() => {}) }, 1500)
  } catch { /* bez localStorage nie pytamy */ }
}
