// Ekran Regulaminu i Polityki prywatności; treść w ../legal.ts.
import { useLocation } from 'react-router-dom'
import { TopBar } from '../components/ui'
import { PRIVACY, TERMS, UPDATED } from '../legal'

export default function Legal() {
  const doc = useLocation().pathname === '/regulamin' ? TERMS : PRIVACY
  return (
    <div className="screen legal">
      <TopBar title={doc.title} back right={<span />} />
      <p className="small dim" style={{ marginTop: 0 }}>Obowiązuje od {UPDATED}</p>
      {doc.sections.map(([h, ps]) => (
        <section key={h}>
          <h3 style={{ fontSize: 16, margin: '20px 0 6px' }}>{h}</h3>
          {ps.map((p, i) => <p key={i} className="muted" style={{ margin: '0 0 8px', lineHeight: 1.5, fontSize: 14 }}>{p}</p>)}
        </section>
      ))}
    </div>
  )
}
