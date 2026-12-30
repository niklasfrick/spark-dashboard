import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './focus.css'
import App from './App.tsx'
import { FONT_FAMILY } from './components/charts/labels'
import { SiteContext } from './hooks/useSite'
import { SITE_MARKER, chooseSite } from './lib/site'

/** index.html asks for the files before it does for this one, so they are seldom
 *  still on their way. */
const FACE_WAIT_MS = 300

const site = chooseSite(
  document.querySelector<HTMLMetaElement>(`meta[name="${SITE_MARKER}"]`)?.content,
  window.location.pathname,
)
document.title = site.title

// All room for text is measured in the app's face, so nothing is drawn before
// that is here: the files index.html preloads, which have ≤ in the weight that
// names a goal. A monitor has to show its values all the same: past the wait, or
// where a file cannot be had, the fallback serves, and hooks/useFaces has it all
// measured again once the file comes.
const faces = Promise.allSettled([
  document.fonts.load(`14px ${FONT_FAMILY}`, 'a≤'),
  document.fonts.load(`700 14px ${FONT_FAMILY}`),
])
const waited = new Promise((resolve) => setTimeout(resolve, FACE_WAIT_MS))

void Promise.race([faces, waited]).then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <SiteContext value={site}>
        <App />
      </SiteContext>
    </StrictMode>,
  ),
)
