import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './focus.css'
import App from './App.tsx'
import { FONT_FAMILY } from './components/charts/labels'

// All room for text is measured in the app's face, so nothing is drawn before
// that is here: the files index.html preloads, which have ≤ in the weight that
// names a goal. Where a file cannot be had, the fallback serves.
const faces = [
  document.fonts.load(`14px ${FONT_FAMILY}`, 'a≤'),
  document.fonts.load(`700 14px ${FONT_FAMILY}`),
]

void Promise.allSettled(faces).then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
)
