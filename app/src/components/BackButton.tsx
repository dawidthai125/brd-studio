import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'

// Zakładki dolnego paska. Z nich „Wstecz” wraca do Projektów, a z Projektów chowa aplikację.
const TABS = ['/bity', '/katalog', '/konto', '/generuj']

// Systemowy przycisk „Wstecz” na Androidzie. Bez tej obsługi Android od razu zamyka aplikację,
// nawet gdy jest otwarty projekt albo okno dialogowe.
export function BackButton() {
  const nav = useNavigate()
  const path = useLocation().pathname
  const pathRef = useRef(path)
  pathRef.current = path

  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return
    const handle = App.addListener('backButton', () => {
      // 1. Otwarte okno (potwierdzenie, wybór) – zamknij je jak dotknięcie tła.
      const sheets = document.querySelectorAll<HTMLElement>('.sheet-bg')
      if (sheets.length) { sheets[sheets.length - 1].click(); return }
      // 2. Notatnik na pełnym ekranie – zwiń go.
      const prompter = document.querySelector<HTMLButtonElement>('.prompter button[aria-label="Zwiń notatnik"]')
      if (prompter) { prompter.click(); return }
      // 3. Ekran z własną obsługą „Wstecz” (np. trwa nagrywanie) – ta sama droga co strzałka w nagłówku.
      const guard = document.querySelector<HTMLButtonElement>('.topbar .back[data-guard]')
      if (guard) { guard.click(); return }
      // 4. Ekran główny – schowaj aplikację (bez zamykania, stan zostaje).
      const p = pathRef.current
      if (p === '/') { void App.minimizeApp(); return }
      // 5. Inna zakładka – wróć do Projektów.
      if (TABS.includes(p)) { nav('/', { replace: true }); return }
      // 6. Projekt, regulamin itp. – poprzedni ekran albo Projekty.
      const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
      if (idx > 0) nav(-1); else nav('/', { replace: true })
    })
    return () => { void handle.then((h) => h.remove()) }
  }, [nav])

  return null
}
