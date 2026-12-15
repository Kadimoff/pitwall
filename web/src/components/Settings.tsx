import { useEffect, useRef, useState } from 'react'
import { Settings as Gear, TriangleAlert } from 'lucide-react'
import { SPEECH_LANGS, setSpeechLang, speechSupported, useSpeechLang } from '../speech'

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
        <button type="button" className="chip chip-yolo" onClick={() => setOpen(true)} title="Yeni agentlər icazə soruşmadan başlayır" data-testid="yolo-chip">
          <TriangleAlert size={11} /> yolo açıq
        </button>
      )}
      <button
        type="button"
        className={`icon-button${open ? ' is-on' : ''}`}
        title="Ayarlar"
        aria-label="Ayarlar"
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
        <div className="settings-pop" role="dialog" aria-label="Ayarlar" data-testid="settings">
          <div className="settings-title">Ayarlar</div>
          <div className="setting">
            <div className="setting-text">
              <div className="setting-name">Yolo rejimi</div>
              <div className="setting-hint">Yeni claude, agy və codex kartları hər addımda icazə soruşmadan başlayır. Shell-ə təsir etmir.</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={yolo}
              aria-label="Yolo rejimi"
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
                <p>
                  Agentlər faylları dəyişəcək, silə və əmrləri <b>səndən soruşmadan</b> işlədəcək. Yalnız etibar etdiyin layihədə və
                  nəticəni izləyə biləndə aç.
                </p>
                <div className="setting-warn-actions">
                  <button type="button" className="button" onClick={() => setAsking(false)}>
                    Ləğv et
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
                    Başa düşdüm, aç
                  </button>
                </div>
              </div>
            </div>
          )}
          <SpeechSetting />
          <div className="settings-foot">Artıq işləyən kartlar dəyişmir; «Yenidən başlat» yeni ayarla başladır.</div>
        </div>
      )}
    </div>
  )
}

/** The language the microphone in the command bar listens for. */
function SpeechSetting() {
  const lang = useSpeechLang()
  return (
    <div className="setting">
      <div className="setting-text">
        <div className="setting-name">Səs dili</div>
        <div className="setting-hint">
          {speechSupported() ? 'Əmr sətrindəki mikrofon bu dildə dinləyir.' : 'Bu brauzer səsli yazmanı bilmir: Chrome və ya Edge-də aç.'}
        </div>
      </div>
      <select className="setting-select" value={lang} onChange={(event) => setSpeechLang(event.target.value)} aria-label="Səs dili" data-testid="speech-lang">
        {SPEECH_LANGS.map((l) => (
          <option key={l.tag} value={l.tag}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  )
}
