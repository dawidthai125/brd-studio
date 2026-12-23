import { Component, type ReactNode } from 'react'
import { reportError } from '../lib/report'

// Gdy ekran się wysypie, zamiast białej strony pokazujemy komunikat i wysyłamy raport błędu.
// Nagrania są w plikach telefonu, więc ponowne uruchomienie ich nie rusza.
export class ErrorScreen extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { reportError('render', error) }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="app"><div className="hero" style={{ justifyContent: 'center', textAlign: 'center', alignItems: 'center' }}>
        <h2 style={{ margin: '0 0 8px' }}>Coś poszło nie tak</h2>
        <p className="muted" style={{ margin: '0 0 20px' }}>Uruchom aplikację ponownie. Twoje nagrania są zapisane w telefonie.</p>
        <button className="btn" onClick={() => { location.hash = '#/'; location.reload() }}>Uruchom ponownie</button>
      </div></div>
    )
  }
}
