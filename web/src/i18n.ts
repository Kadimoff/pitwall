/**
 * The interface language (S-81). A string is written in both languages next
 * to the code that shows it: `L('Bağla', 'Close')`. The language is picked once,
 * when the page loads; changing it in Settings saves it and reloads the page.
 *
 * With nothing picked, the browser's languages decide: Azerbaijani when one of
 * them is, English otherwise.
 */

export type Lang = 'az' | 'en'

export const LANGS: { id: Lang; name: string }[] = [
  { id: 'az', name: 'Azərbaycanca' },
  { id: 'en', name: 'English' },
]

const KEY = 'pitwall.lang'

function pick(): Lang {
  try {
    const saved = window.localStorage.getItem(KEY)
    if (saved === 'az' || saved === 'en') return saved
  } catch {
    // No storage (a locked-down browser): the browser's language.
  }
  const wanted = navigator.languages?.length ? navigator.languages : [navigator.language]
  return wanted.some((tag) => tag?.toLowerCase().startsWith('az')) ? 'az' : 'en'
}

/** The language of this page load. */
export const lang: Lang = pick()
document.documentElement.lang = lang

/** The string in the interface's language. */
export function L(az: string, en: string): string {
  return lang === 'en' ? en : az
}

/** Saves the language and loads the page again in it. */
export function setLang(next: Lang) {
  if (next === lang) return
  window.localStorage.setItem(KEY, next)
  window.location.reload()
}
