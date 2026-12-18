import type { DetailedHTMLProps } from 'react'
import '../vendor/kitty2d.js'
import '../kitty.css'
import { L } from '../i18n'
import { useMainMood, type KittyState } from '../mainMood'

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'kitty-2d': DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
        state?: KittyState
      }
    }
  }
}

function moodLabel(state: KittyState): string {
  switch (state) {
    case 'sleep':
      return L('Main: yatır', 'Main: sleeping')
    case 'idle':
      return L('Main: hazırdır', 'Main: idle')
    case 'thinking':
      return L('Main: düşünür', 'Main: thinking')
    case 'working':
      return L('Main: işləyir', 'Main: working')
    case 'debug':
      return L('Main: yoxlayır', 'Main: debugging')
    case 'success':
      return L('Main: bitirdi', 'Main: done')
    case 'error':
      return L('Main: xəta', 'Main: error')
  }
}

/** Main's live mascot in the command bar; clicking it toggles the Thread panel. */
export function Kitty({ onClick, open }: { onClick: () => void; open: boolean }) {
  const state = useMainMood()
  const label = moodLabel(state)

  return (
    <button
      type="button"
      className={`kitty-btn${open ? ' is-on' : ''}`}
      data-testid="kitty"
      data-state={state}
      aria-label={label}
      title={label}
      aria-expanded={open}
      onClick={onClick}
    >
      <kitty-2d state={state} aria-hidden="true" />
    </button>
  )
}
