// The game's words in Azerbaijani and English (S-98). The language is picked
// once, when the page loads: `?lang=az|en` first, then the browser's
// languages (Azerbaijani when one of them is), then English.

export const WORDS = {
  az: {
    name: 'İlan',
    score: 'Xal',
    best: 'Rekord',
    newBest: 'Yeni rekord',
    length: 'Uzunluq',
    pause: 'Fasilə',
    resume: 'Davam',
    restart: 'Yenidən',
    space: 'Boşluq',
    board: 'Oyun sahəsi',
    canvas: '20x20 ilan sahəsi',
    controls: 'İdarəetmə',
    up: 'Yuxarı',
    left: 'Sola',
    right: 'Sağa',
    down: 'Aşağı',
    hintMove: 'yön',
    hintPause: 'fasilə',
    hintRestart: 'yenidən',
    readyHint: 'Başlamaq üçün ox düyməsi, WASD və ya sürüşdürün',
    pausedHint: 'Davam etmək üçün Boşluq düyməsini basın',
    over: 'Oyun bitdi',
    won: 'Qalib gəldin',
    againHint: 'Yenidən başlamaq üçün Enter və ya R basın',
  },
  en: {
    name: 'Snake',
    score: 'Score',
    best: 'Best',
    newBest: 'New best',
    length: 'Length',
    pause: 'Pause',
    resume: 'Resume',
    restart: 'Restart',
    space: 'Space',
    board: 'Game board',
    canvas: '20x20 snake board',
    controls: 'Controls',
    up: 'Up',
    left: 'Left',
    right: 'Right',
    down: 'Down',
    hintMove: 'move',
    hintPause: 'pause',
    hintRestart: 'restart',
    readyHint: 'Arrow keys, WASD or swipe to start',
    pausedHint: 'Press Space to go on',
    over: 'Game over',
    won: 'You won',
    againHint: 'Press Enter or R to play again',
  },
};

/** The language for a query string and the browser's languages. */
export function pickLang(search = '', languages = []) {
  const asked = new URLSearchParams(search).get('lang');
  if (asked === 'az' || asked === 'en') return asked;
  return languages.some((tag) => typeof tag === 'string' && tag.toLowerCase().startsWith('az')) ? 'az' : 'en';
}

const here = typeof window === 'undefined' ? null : window;

/** The language of this page load. */
export const lang = here
  ? pickLang(here.location.search, here.navigator.languages?.length ? here.navigator.languages : [here.navigator.language])
  : 'en';

/** A word in the page's language. */
export function t(key) {
  return WORDS[lang][key] ?? WORDS.en[key] ?? key;
}

/**
 * Fills the page's fixed words: `data-t` sets the text, `data-t-label` the
 * aria-label. Also <html lang> and the title.
 */
export function applyWords(doc) {
  doc.documentElement.lang = lang;
  doc.title = t('name');
  for (const el of doc.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const el of doc.querySelectorAll('[data-t-label]')) el.setAttribute('aria-label', t(el.dataset.tLabel));
}
