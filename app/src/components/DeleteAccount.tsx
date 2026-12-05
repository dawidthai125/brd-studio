// Usuwanie konta – dostępne z ekranu Konto i z paywalla (Apple 5.1.1(v): bez subskrypcji też trzeba móc usunąć konto).
import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { deleteAccount, BEAT_GEN } from '../lib/api'
import { Sheet, useToast, errText } from './ui'

export default function DeleteAccount({ subActive, compact }: { subActive: boolean; compact?: boolean }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const doDelete = async () => {
    setBusy(true)
    try { await deleteAccount() } catch (e) { toast(errText(e), true) } finally { setBusy(false) }
  }
  return (
    <>
      {compact
        ? <button className="btn ghost sm" onClick={() => { setText(''); setOpen(true) }}>Usuń konto</button>
        : <button className="btn ghost danger block" style={{ marginTop: 10 }} onClick={() => { setText(''); setOpen(true) }}><Trash2 size={18} />Usuń konto</button>}
      <Sheet open={open} onClose={() => setOpen(false)}>
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Usunąć konto na zawsze?</h2>
        <p className="muted small" style={{ marginTop: 0 }}>Usuniemy wszystkie projekty, nagrania, bity, mastery{BEAT_GEN ? ' i BRD Coins' : ''}. Tego nie da się cofnąć.</p>
        {subActive && <p className="small" style={{ color: 'var(--warn)' }}>Subskrypcję anuluj osobno w ustawieniach App Store lub Google Play – usunięcie konta jej nie zatrzymuje.</p>}
        <label className="field"><span>Wpisz USUŃ, żeby potwierdzić</span><input className="input" value={text} onChange={(e) => setText(e.target.value)} autoCapitalize="characters" /></label>
        <div className="spacer" />
        <button className="btn block" style={{ background: '#FF3344', border: 0, color: '#fff' }} disabled={text.trim().toUpperCase() !== 'USUŃ' || busy} onClick={doDelete}>{busy ? 'Usuwam…' : 'Usuń konto'}</button>
        <button className="btn ghost block" onClick={() => setOpen(false)}>Anuluj</button>
      </Sheet>
    </>
  )
}
