// Speaking a command instead of typing it: the browser's speech recognition
// (Chrome, Edge, Safari). The language is the person's pick, Azerbaijani first.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'

/** The part of the Web Speech API used here. */
type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

type RecognitionClass = new () => Recognition

function recognitionClass(): RecognitionClass | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** Whether this browser can listen at all. */
export const speechSupported = () => recognitionClass() !== null

/** The languages offered, as BCP 47 tags with their names. */
export const SPEECH_LANGS: readonly { tag: string; name: string }[] = [
  { tag: 'az-AZ', name: 'Azərbaycanca' },
  { tag: 'tr-TR', name: 'Türkcə' },
  { tag: 'en-US', name: 'English' },
  { tag: 'ru-RU', name: 'Русский' },
]

const LANG_KEY = 'orch.speechLang'
const langListeners = new Set<() => void>()

function currentLang(): string {
  const saved = window.localStorage.getItem(LANG_KEY)
  return SPEECH_LANGS.some((l) => l.tag === saved) ? (saved as string) : SPEECH_LANGS[0].tag
}

export function setSpeechLang(tag: string) {
  window.localStorage.setItem(LANG_KEY, tag)
  langListeners.forEach((l) => l())
}

export function useSpeechLang(): string {
  return useSyncExternalStore(
    (listener) => {
      langListeners.add(listener)
      return () => langListeners.delete(listener)
    },
    currentLang,
  )
}

/** What a failure means to the person, or null when it needs no word. */
function problem(error: string): string | null {
  switch (error) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Mikrofona icazə verilmədi'
    case 'audio-capture':
      return 'Mikrofon tapılmadı'
    case 'network':
      return 'Səs tanıma xidmətinə qoşulmaq olmadı'
    case 'language-not-supported':
      return 'Bu dil bu brauzerdə tanınmır'
    case 'no-speech':
      return 'Səs eşidilmədi'
    default:
      return null
  }
}

/**
 * Listens once: `onText(final, partial)` gets the recognised text as it
 * comes, the finished part first. Stops by itself after a pause.
 */
export function useSpeech(onText: (final: string, partial: string) => void) {
  const lang = useSpeechLang()
  const [listening, setListening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const recognition = useRef<Recognition | null>(null)
  const latest = useRef(onText)
  latest.current = onText

  const stop = useCallback(() => recognition.current?.stop(), [])

  const start = useCallback(() => {
    const Class = recognitionClass()
    if (!Class || recognition.current) return
    const r = new Class()
    r.lang = lang
    r.continuous = false
    r.interimResults = true
    let final = ''
    r.onresult = (event) => {
      let partial = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        if (result.isFinal) final += result[0].transcript
        else partial += result[0].transcript
      }
      latest.current(final.trim(), partial.trim())
    }
    r.onerror = (event) => setError(problem(event.error))
    r.onend = () => {
      recognition.current = null
      setListening(false)
    }
    recognition.current = r
    setError(null)
    setListening(true)
    try {
      r.start()
    } catch {
      recognition.current = null
      setListening(false)
      setError('Səs tanıma başlamadı')
    }
  }, [lang])

  // A note about a failure goes away by itself.
  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(null), 4000)
    return () => window.clearTimeout(timer)
  }, [error])

  useEffect(() => () => recognition.current?.abort(), [])

  return { listening, error, start, stop, lang }
}
