import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/caveat'
import '@xyflow/react/dist/style.css'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import './theme'
import { App } from './App'
import { installZoomFix } from './zoomFix'

const root = document.getElementById('root')
if (!root) throw new Error('#root element missing from index.html')

installZoomFix()

// xterm measures its cells when a terminal opens, so the font must be ready by then.
const fonts = Promise.all([
  document.fonts.load('13px "JetBrains Mono Variable"'),
  document.fonts.load('13px "JetBrainsMono Nerd Font Mono"'),
  document.fonts.load('13px "Geist Variable"'),
]).catch(() => undefined)
const timeout = new Promise((resolve) => window.setTimeout(resolve, 1500))

void Promise.race([fonts, timeout]).then(() => {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
