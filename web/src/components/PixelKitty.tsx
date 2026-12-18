import type { CSSProperties } from 'react'
import type { Phase } from '../boardApi'
import type { KittyState } from '../mainMood'
import atlas from '../assets/kitty/atlas.json'
import debugSprite from '../assets/kitty/kitty-debug.png'
import errorSprite from '../assets/kitty/kitty-error.png'
import idleSprite from '../assets/kitty/kitty-idle.png'
import sleepSprite from '../assets/kitty/kitty-sleep.png'
import successSprite from '../assets/kitty/kitty-success.png'
import thinkingSprite from '../assets/kitty/kitty-thinking.png'
import workingSprite from '../assets/kitty/kitty-working.png'
import './PixelKitty.css'

type SpriteSpec = {
  src: string
  frames: number
  fps: number
}

const SPRITES: Record<KittyState, SpriteSpec> = {
  idle: { src: idleSprite, frames: atlas.states.idle.frames, fps: atlas.states.idle.fps },
  thinking: { src: thinkingSprite, frames: atlas.states.thinking.frames, fps: atlas.states.thinking.fps },
  working: { src: workingSprite, frames: atlas.states.working.frames, fps: atlas.states.working.fps },
  success: { src: successSprite, frames: atlas.states.success.frames, fps: atlas.states.success.fps },
  error: { src: errorSprite, frames: atlas.states.error.frames, fps: atlas.states.error.fps },
  debug: { src: debugSprite, frames: atlas.states.debug.frames, fps: atlas.states.debug.fps },
  sleep: { src: sleepSprite, frames: atlas.states.sleep.frames, fps: atlas.states.sleep.fps },
}

const PHASE_TO_KITTY: Record<Phase, KittyState> = {
  connecting: 'thinking',
  running: 'working',
  waiting: 'idle',
  ready: 'idle',
  paused: 'sleep',
  exited: 'success',
  gone: 'error',
}

/** Maps a terminal card's lifecycle `Phase` to a `PixelKitty` mood state. */
export function phaseToKittyState(phase: Phase): KittyState {
  return PHASE_TO_KITTY[phase]
}

export type PixelKittyProps = {
  state: KittyState
  size?: number
  className?: string
  title?: string
}

/** Crisp pixel-art Kitty mascot animated from sprite sheets in `src/assets/kitty`. */
export function PixelKitty({ state, size = atlas.frameHeight, className, title }: PixelKittyProps) {
  const spec = SPRITES[state] ?? SPRITES.idle
  const height = Math.max(1, Math.round(size))
  const width = Math.max(1, Math.round((height * atlas.frameWidth) / atlas.frameHeight))
  const durationSec = spec.frames / spec.fps

  const style = {
    '--kitty-w': `${width}px`,
    '--kitty-h': `${height}px`,
    '--kitty-frames': spec.frames,
    '--kitty-duration': `${durationSec}s`,
  } as CSSProperties

  return (
    <span
      className={className ? `pixel-kitty ${className}` : 'pixel-kitty'}
      style={style}
      title={title}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <img
        key={state}
        className="pixel-kitty__strip"
        src={spec.src}
        alt=""
        draggable={false}
      />
    </span>
  )
}
