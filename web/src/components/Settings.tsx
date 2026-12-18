import { useEffect, useRef, useState } from 'react'
import { Settings as Gear, TriangleAlert } from 'lucide-react'
import { askWhisper, type EnginePick, pickEngine, recordingSupported, SPEECH_LANGS, setSpeechEngine, setSpeechLang, speechSupported, useEnginePick, useSpeechLang, useWhisperStatus } from '../speech'
import { L, LANGS, lang, setLang, type Lang } from '../i18n'

type Props = {
  yolo: boolean
  onYolo: (on: boolean) => void
}

/** The gear in the top bar and its panel. Yolo is the one setting so far. */
export function Settings({ yolo, onYolo }: Props) {
  const [open, setOpen] = useState(false)
  // Turning yolo on takes a second, deliberate click.
  const [asking, setAsking] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
      setAsking(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      setAsking(false)
    }
    window.addEventListener('mousedown', close, { capture: true })
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close, { capture: true })
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="settings" ref={rootRef}>
      {yolo && (
        <button type="button" className="chip chip-yolo" onClick={() => setOpen(true)} title={L('Yeni agentlər icazə soruşmadan başlayır', 'New agents start without asking for permission')} data-testid="yolo-chip">
          <TriangleAlert size={11} /> {L('yolo açıq', 'yolo on')}
        </button>
      )}
      <button
        type="button"
        className={`icon-button${open ? ' is-on' : ''}`}
        title={L('Ayarlar', 'Settings')}
        aria-label={L('Ayarlar', 'Settings')}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          setAsking(false)
        }}
        data-testid="settings-open"
      >
        <Gear size={15} />
      </button>
      {open && (
        <div className="settings-pop" role="dialog" aria-label={L('Ayarlar', 'Settings')} data-testid="settings">
          <div className="settings-title">{L('Ayarlar', 'Settings')}</div>
          <LangSetting />
          <div className="setting">
            <div className="setting-text">
              <div className="setting-name">{L('Yolo rejimi', 'Yolo mode')}</div>
              <div className="setting-hint">
                {L(
                  'Yeni claude, agy, codex və opencode kartları hər addımda icazə soruşmadan başlayır. Shell-ə təsir etmir.',
                  'New claude, agy, codex and opencode cards start without asking for permission at each step. Shells are not affected.',
                )}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={yolo}
              aria-label={L('Yolo rejimi', 'Yolo mode')}
              className={`switch${yolo ? ' is-on' : ''}`}
              onClick={() => (yolo ? onYolo(false) : setAsking(true))}
              data-testid="yolo-switch"
            >
              <span className="switch-knob" />
            </button>
          </div>
          {asking && !yolo && (
            <div className="setting-warn" data-testid="yolo-warn">
              <TriangleAlert size={14} />
              <div>
                {lang === 'en' ? (
                  <p>
                    Agents will change and delete files and run commands <b>without asking you</b>. Turn it on only in a project you trust,
                    when you can watch what they do.
                  </p>
                ) : (
                  <p>
                    Agentlər faylları dəyişəcək, silə və əmrləri <b>səndən soruşmadan</b> işlədəcək. Yalnız etibar etdiyin layihədə və
                    nəticəni izləyə biləndə aç.
                  </p>
                )}
                <div className="setting-warn-actions">
                  <button type="button" className="button" onClick={() => setAsking(false)}>
                    {L('Ləğv et', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    className="button button-danger"
                    onClick={() => {
                      onYolo(true)
                      setAsking(false)
                    }}
                    data-testid="yolo-confirm"
                  >
                    {L('Başa düşdüm, aç', 'I understand, turn it on')}
                  </button>
                </div>
              </div>
            </div>
          )}
          <SpeechSetting />
          <EngineSetting />
          <div className="settings-foot">
            {L('Artıq işləyən kartlar dəyişmir; «Yenidən başlat» yeni ayarla başladır.', 'Cards already running keep their setting; «Restart» starts them with the new one.')}
          </div>
        </div>
      )}
    </div>
  )
}

/** The interface's language (S-81): picking one reloads the page in it. */
function LangSetting() {
  return (
    <div className="setting">
      <div className="setting-text">
        <div className="setting-name">{L('İnterfeys dili', 'Interface language')}</div>
        <div className="setting-hint">{L('Seçəndə səhifə yenidən yüklənir.', 'The page reloads when you pick one.')}</div>
      </div>
      <select
        className="setting-select"
        value={lang}
        onChange={(event) => setLang(event.target.value as Lang)}
        aria-label={L('İnterfeys dili', 'Interface language')}
        data-testid="ui-lang"
      >
        {LANGS.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  )
}

/**
 * Which engine the microphone uses (T-106): the browser's own where it can
 * listen, else Whisper on this machine; or one of them always.
 */
function EngineSetting() {
  const pick = useEnginePick()
  const whisper = useWhisperStatus()
  const { engine, why } = pickEngine(pick, whisper)
  const names: Record<EnginePick, string> = {
    auto: L('Avtomatik', 'Automatic'),
    browser: L('Brauzer', 'Browser'),
    whisper: 'Whisper',
  }
  const now = engine === 'whisper' ? L(`Whisper (lokal, ${whisper?.model} modeli)`, `Whisper (local, ${whisper?.model} model)`) : engine === 'browser' ? L('brauzerin özü', 'the browser itself') : null
  return (
    <div className="setting">
      <div className="setting-text">
        <div className="setting-name">{L('Səs tanıma', 'Speech recognition')}</div>
        <div className="setting-hint" data-testid="speech-engine-hint">
          {now ? L(`İndi: ${now}.`, `Now: ${now}.`) : why}
          {!speechSupported() && recordingSupported() && !whisper?.model && whisper?.missing
            ? L(' Quraşdırmaq: scripts/install-whisper.sh', ' To install: scripts/install-whisper.sh')
            : ''}
        </div>
      </div>
      <select
        className="setting-select"
        value={pick}
        onChange={(event) => {
          setSpeechEngine(event.target.value as EnginePick)
          void askWhisper(true)
        }}
        aria-label={L('Səs tanıma', 'Speech recognition')}
        data-testid="speech-engine"
      >
        {(Object.keys(names) as EnginePick[]).map((id) => (
          <option key={id} value={id}>
            {names[id]}
          </option>
        ))}
      </select>
    </div>
  )
}

/** The language the microphone in the command bar listens for. */
function SpeechSetting() {
  const speech = useSpeechLang()
  return (
    <div className="setting">
      <div className="setting-text">
        <div className="setting-name">{L('Səs dili', 'Voice language')}</div>
        <div className="setting-hint">{L('Əmr sətrindəki mikrofon bu dildə dinləyir.', 'The microphone in the command bar listens in this language.')}</div>
      </div>
      <select
        className="setting-select"
        value={speech}
        onChange={(event) => setSpeechLang(event.target.value)}
        aria-label={L('Səs dili', 'Voice language')}
        data-testid="speech-lang"
      >
        {SPEECH_LANGS.map((l) => (
          <option key={l.tag} value={l.tag}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  )
}
