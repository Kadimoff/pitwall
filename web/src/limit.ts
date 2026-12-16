// Name fields with a length cap say when the cap is reached (S-108). The
// browser's maxLength drops the letters past it without a word: a 52-letter
// tab name was kept as its first 40 and nothing said so.

import type { ClipboardEvent, FormEvent, SyntheticEvent } from 'react'
import { L } from './i18n'

/**
 * Props for an `<input>` that holds at most `max` letters. Full, it takes the
 * warning colour (`data-full`) and its title says the cap; a letter or a paste
 * past the cap shakes it once (`data-bump`; with reduced motion only the
 * colour is left).
 */
export function capped(max: number) {
  const mark = (input: HTMLInputElement) => {
    const full = input.value.length >= max
    input.toggleAttribute('data-full', full)
    if (full) input.title = L(`Ən çox ${max} hərf`, `At most ${max} letters`)
    else input.removeAttribute('title')
  }
  const bump = (input: HTMLInputElement, adding: number) => {
    const chosen = (input.selectionEnd ?? 0) - (input.selectionStart ?? 0)
    if (input.value.length - chosen + adding <= max) return
    // Off and on again, so a second letter shakes it again.
    input.removeAttribute('data-bump')
    void input.offsetWidth
    input.setAttribute('data-bump', '')
  }
  return {
    maxLength: max,
    ref: (input: HTMLInputElement | null) => {
      if (input) mark(input)
    },
    onInput: (event: FormEvent<HTMLInputElement>) => mark(event.currentTarget),
    onBeforeInput: (event: SyntheticEvent<HTMLInputElement>) => {
      const data = (event.nativeEvent as InputEvent).data
      if (data) bump(event.currentTarget, data.length)
    },
    onPaste: (event: ClipboardEvent<HTMLInputElement>) => bump(event.currentTarget, event.clipboardData.getData('text').length),
    onAnimationEnd: (event: SyntheticEvent<HTMLInputElement>) => event.currentTarget.removeAttribute('data-bump'),
  }
}
