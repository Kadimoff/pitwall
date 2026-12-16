// Speaking a command instead of typing it. Two engines:
// - the browser's speech recognition (Chrome, Edge, Safari): words come as
//   they are said;
// - Whisper on this machine (T-106), for browsers that cannot listen (Firefox,
//   LibreWolf): the page records until a pause, `pitwall serve` turns the
//   audio into text with whisper.cpp, and the words come at once.
// The language is the person's pick, Azerbaijani first.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { L, lang } from './i18n'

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

/** Whether this browser can listen by itself. */
export const speechSupported = () => recognitionClass() !== null

/** Whether this browser can record the microphone (for Whisper). */
export const recordingSupported = () =>
  typeof window.MediaRecorder === 'function' && typeof navigator.mediaDevices?.getUserMedia === 'function'

/** Which engine the person wants: `auto` is the browser's where it can listen, else Whisper. */
export type EnginePick = 'auto' | 'browser' | 'whisper'
export type Engine = 'browser' | 'whisper'

const ENGINE_KEY = 'pitwall.speechEngine'
const engineListeners = new Set<() => void>()

function currentEnginePick(): EnginePick {
  const saved = window.localStorage.getItem(ENGINE_KEY)
  return saved === 'browser' || saved === 'whisper' ? saved : 'auto'
}

export function setSpeechEngine(pick: EnginePick) {
  window.localStorage.setItem(ENGINE_KEY, pick)
  engineListeners.forEach((l) => l())
}

export function useEnginePick(): EnginePick {
  return useSyncExternalStore(
    (listener) => {
      engineListeners.add(listener)
      return () => engineListeners.delete(listener)
    },
    currentEnginePick,
  )
}

/** What the server says about Whisper: its model, or what is missing. */
export type WhisperStatus = { model: string | null; missing: string }

let whisperStatus: WhisperStatus | null = null
let whisperAsked: Promise<void> | null = null
const whisperListeners = new Set<() => void>()

/** Asks the server once (again with `fresh`) whether Whisper is there. */
export function askWhisper(fresh = false): Promise<void> {
  if (whisperAsked && !fresh) return whisperAsked
  whisperAsked = fetch('/api/speech')
    .then((response) => (response.ok ? response.json() : null))
    .then((body: { engine?: string | null; model?: string; missing?: string } | null) => {
      whisperStatus = body?.engine ? { model: body.model ?? '?', missing: '' } : { model: null, missing: body?.missing ?? '' }
    })
    .catch(() => {
      whisperStatus = { model: null, missing: L('Serverə qoşulmaq olmur', 'Cannot reach the server') }
    })
    .finally(() => whisperListeners.forEach((l) => l()))
  return whisperAsked
}

export function useWhisperStatus(): WhisperStatus | null {
  const status = useSyncExternalStore(
    (listener) => {
      whisperListeners.add(listener)
      return () => whisperListeners.delete(listener)
    },
    () => whisperStatus,
  )
  useEffect(() => void askWhisper(), [])
  return status
}

/** The engine the microphone uses now, or null with the reason it has none. */
export function pickEngine(pick: EnginePick, whisper: WhisperStatus | null): { engine: Engine | null; why: string } {
  const browser = speechSupported()
  const server = !!whisper?.model && recordingSupported()
  const noWhisper = whisper?.missing
    ? L(`Whisper yoxdur: ${whisper.missing}`, `No Whisper: ${whisper.missing}`)
    : L('Whisper yoxlanır…', 'Looking for Whisper…')
  if (pick === 'browser') return browser ? { engine: 'browser', why: '' } : { engine: null, why: L('Bu brauzer özü dinləyə bilmir: ayarlarda Whisper seç', 'This browser cannot listen by itself: pick Whisper in Settings') }
  if (pick === 'whisper') return server ? { engine: 'whisper', why: '' } : { engine: null, why: noWhisper }
  if (browser) return { engine: 'browser', why: '' }
  if (server) return { engine: 'whisper', why: '' }
  return {
    engine: null,
    why: L(
      `Bu brauzer özü dinləyə bilmir (Chrome və ya Edge-də aç), ${whisper?.missing ? `Whisper da yoxdur: ${whisper.missing}` : 'Whisper yoxlanır'}`,
      `This browser cannot listen by itself (open it in Chrome or Edge), ${whisper?.missing ? `and there is no Whisper: ${whisper.missing}` : 'looking for Whisper'}`,
    ),
  }
}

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
  // Not picked yet: the interface's language (S-92).
  return SPEECH_LANGS.some((l) => l.tag === saved) ? (saved as string) : lang === 'en' ? 'en-US' : 'az-AZ'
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
      return L('Mikrofona icazə verilmədi', 'The microphone was not allowed')
    case 'audio-capture':
      return L('Mikrofon tapılmadı', 'No microphone found')
    case 'network':
      return L('Səs tanıma xidmətinə qoşulmaq olmadı', 'Could not reach the speech service')
    case 'language-not-supported':
      return L('Bu dil bu brauzerdə tanınmır', 'This browser does not know this language')
    case 'no-speech':
      return L('Səs eşidilmədi', 'No speech was heard')
    default:
      return null
  }
}

/** Loudness (RMS) above which the microphone hears speech. */
const SPEAKING = 0.02
/** A pause this long after speech ends the recording. */
const PAUSE_MS = 1500
/** Nothing heard for this long: the recording ends with a word. */
const NOTHING_MS = 8000
/** The longest recording. */
const LONGEST_MS = 60_000

/** The recorder's format: Opus in WebM (Chromium) or Ogg (Firefox). */
function recordingType(): string | undefined {
  return ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/ogg'].find((type) => MediaRecorder.isTypeSupported(type))
}

/** What the server said when it could not read the audio. */
async function serverProblem(response: Response): Promise<string> {
  const said = (await response.text().catch(() => '')).trim()
  return L(`Səs mətnə çevrilmədi: ${said || response.status}`, `The speech was not read: ${said || response.status}`)
}

/**
 * Listens once: `onText(final, partial)` gets the recognised text as it
 * comes, the finished part first. Stops by itself after a pause. With
 * Whisper the words come once the recording is read (`reading`).
 */
export function useSpeech(onText: (final: string, partial: string) => void) {
  const lang = useSpeechLang()
  const pick = useEnginePick()
  const whisper = useWhisperStatus()
  const { engine, why } = pickEngine(pick, whisper)
  const [listening, setListening] = useState(false)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const recognition = useRef<Recognition | null>(null)
  const recorder = useRef<{ stop: (send: boolean) => void } | null>(null)
  /** Asking for the microphone: a stop meanwhile cancels the recording. */
  const opening = useRef<{ cancelled: boolean } | null>(null)
  const latest = useRef(onText)
  latest.current = onText

  const stop = useCallback(() => {
    recognition.current?.stop()
    recorder.current?.stop(true)
    if (opening.current) opening.current.cancelled = true
  }, [])

  /** Records until a pause (or `stop`), then has the server read it. False when it did not start. */
  const record = useCallback(async (asked: { cancelled: boolean }): Promise<boolean> => {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      const name = (err as { name?: string }).name
      setError(name === 'NotFoundError' ? L('Mikrofon tapılmadı', 'No microphone found') : L('Mikrofona icazə verilmədi', 'The microphone was not allowed'))
      return false
    }
    if (asked.cancelled) {
      stream.getTracks().forEach((track) => track.stop())
      return false
    }
    const type = recordingType()
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined)
    const chunks: Blob[] = []
    rec.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data)
    }
    // Loudness, to end the recording at a pause the way the browser's engine does.
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    const context = AudioCtx ? new AudioCtx() : null
    const analyser = context?.createAnalyser()
    if (context && analyser) {
      context.createMediaStreamSource(stream).connect(analyser)
      void context.resume().catch(() => undefined)
    }
    const samples = new Float32Array(analyser?.fftSize ?? 0)
    const began = Date.now()
    let heard = false
    let quietSince = Date.now()
    let send = true
    const timer = window.setInterval(() => {
      const now = Date.now()
      if (analyser) {
        analyser.getFloatTimeDomainData(samples)
        const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / (samples.length || 1))
        if (rms > SPEAKING) {
          heard = true
          quietSince = now
        }
      }
      if ((heard && now - quietSince > PAUSE_MS) || now - began > LONGEST_MS) finish(true)
      else if (!heard && analyser && now - began > NOTHING_MS) {
        setError(L('Səs eşidilmədi', 'No speech was heard'))
        finish(false)
      }
    }, 100)
    const finish = (keep: boolean) => {
      send = keep
      window.clearInterval(timer)
      if (rec.state !== 'inactive') rec.stop()
    }
    rec.onstop = async () => {
      window.clearInterval(timer)
      stream.getTracks().forEach((track) => track.stop())
      void context?.close()
      recorder.current = null
      setListening(false)
      if (!send || !chunks.length) return
      setReading(true)
      try {
        const response = await fetch(`/api/speech?lang=${encodeURIComponent(lang)}`, { method: 'POST', body: new Blob(chunks, { type: rec.mimeType }) })
        if (!response.ok) {
          setError(await serverProblem(response))
          return
        }
        const { text } = (await response.json()) as { text: string }
        if (text.trim()) latest.current(text.trim(), '')
        else setError(L('Səs eşidilmədi', 'No speech was heard'))
      } catch {
        setError(L('Serverə qoşulmaq olmur', 'Cannot reach the server'))
      } finally {
        setReading(false)
      }
    }
    recorder.current = { stop: finish }
    rec.start(250)
    return true
  }, [lang])

  const start = useCallback(() => {
    if (recognition.current || recorder.current || opening.current || reading) return
    if (engine === 'whisper') {
      const asked = { cancelled: false }
      opening.current = asked
      setError(null)
      setListening(true)
      void record(asked).then((started) => {
        opening.current = null
        if (!started) setListening(false)
      })
      return
    }
    const Class = recognitionClass()
    if (!Class) return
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
      setError(L('Səs tanıma başlamadı', 'Speech recognition did not start'))
    }
  }, [engine, lang, reading, record])

  // A note about a failure goes away by itself.
  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(null), 4000)
    return () => window.clearTimeout(timer)
  }, [error])

  useEffect(
    () => () => {
      recognition.current?.abort()
      recorder.current?.stop(false)
    },
    [],
  )

  return { listening, reading, error, start, stop, lang, engine, why, model: whisper?.model ?? null }
}
