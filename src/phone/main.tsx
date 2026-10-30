import React, { Component, type ErrorInfo, type ReactNode } from 'react'
import ReactDOM from 'react-dom/client'
import PhoneApp from './PhoneApp'
import '../fonts'
import './phone.css'

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Aarvis phone crashed', error, info.componentStack)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="ph-crash">
        <h1>Something broke</h1>
        <p>Your tasks are safe on this phone.</p>
        <button type="button" onClick={() => window.location.reload()}>Reload Aarvis</button>
      </div>
    )
  }
}

document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#040b12')
document.title = 'Aarvis'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Boundary>
      <PhoneApp />
    </Boundary>
  </React.StrictMode>,
)

// Lets the app open from its last good copy if the PC is switched off or out of reach.
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/aarvis-sw.js').catch(() => undefined)
  })
}
