// xterm.js maps the mouse to cells with the terminal's on-screen rectangle
// (scaled by the board's zoom) but its unscaled cell size, so at any zoom but
// 100% clicks and selections land on the wrong cell (T-003). Before xterm sees
// a mouse event, this rewrites its coordinates to what they would be at 100%.

let zoom = 1
/** A button is held; `pressed` is the terminal it went down on, or null if elsewhere. */
let down = false
let pressed: HTMLElement | null = null

export function setBoardZoom(value: number): void {
  zoom = value
  // Lets CSS keep some things (the wire dots) the same size on screen.
  document.documentElement.style.setProperty('--zoom', String(value))
}

const EVENTS = ['mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'wheel'] as const

function screenOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  const terminal = target.closest('.xterm')
  return terminal?.querySelector<HTMLElement>('.xterm-screen') ?? null
}

function correct(event: MouseEvent): void {
  if (event.type === 'mousedown') {
    down = true
    pressed = screenOf(event.target)
  }
  // While a button is held, only the drag that began in a terminal belongs to
  // xterm. A wire or a card dragged across a terminal must keep its real
  // coordinates, or the board follows a pointer that is not there.
  const screen = down ? pressed : screenOf(event.target)
  if (event.type === 'mouseup') {
    queueMicrotask(() => {
      down = false
      pressed = null
    })
  }
  if (!screen || Math.abs(zoom - 1) < 0.001) return
  const rect = screen.getBoundingClientRect()
  const x = rect.left + (event.clientX - rect.left) / zoom
  const y = rect.top + (event.clientY - rect.top) / zoom
  Object.defineProperty(event, 'clientX', { value: x, configurable: true })
  Object.defineProperty(event, 'clientY', { value: y, configurable: true })
}

let installed = false

/** Installs the correction once, ahead of every other listener. */
export function installZoomFix(): void {
  if (installed) return
  installed = true
  for (const type of EVENTS) window.addEventListener(type, correct as EventListener, { capture: true })
}
