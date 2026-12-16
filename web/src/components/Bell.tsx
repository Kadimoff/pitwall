import { useEffect, useRef, useState } from 'react'
import { Bell as BellIcon, Send, X } from 'lucide-react'
import { L, lang } from '../i18n'
import type { Question } from '../App'

/**
 * Questions agents asked the person (ask_human). The count rings on the
 * bell; the list offers the agent's answers as buttons and a field for the
 * person's own. An answer is typed into the asking agent's terminal.
 */
export function Bell({ questions, onAnswer, onDismiss }: {
  questions: Question[]
  onAnswer: (id: string, answer: string) => void
  onDismiss: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  // A new question opens nothing by itself, but the bell swings once.
  const [ring, setRing] = useState(0)
  const count = useRef(questions.length)
  useEffect(() => {
    if (questions.length > count.current) setRing((n) => n + 1)
    count.current = questions.length
  }, [questions.length])
  useEffect(() => {
    if (!open) return
    const away = (event: MouseEvent) => !ref.current?.contains(event.target as Node) && setOpen(false)
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false)
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const label = questions.length
    ? L(`${questions.length} sual səni gözləyir`, `${questions.length} ${questions.length === 1 ? 'question waits' : 'questions wait'} for you`)
    : L('Sual yoxdur', 'No questions')
  return (
    <div className="bell" ref={ref}>
      <button
        type="button"
        className={`icon-button bell-button${questions.length ? ' has-news' : ''}`}
        title={label}
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="bell"
      >
        <span key={ring} className={ring ? 'bell-swing' : undefined}>
          <BellIcon size={15} />
        </span>
        {questions.length > 0 && (
          <span className="bell-count" data-testid="bell-count">
            {questions.length}
          </span>
        )}
      </button>
      {open && (
        <div className="popover bell-pop" role="dialog" aria-label={L('Agentlərin sualları', "The agents' questions")} data-testid="bell-pop">
          <header className="bell-head">
            <span>{L('Suallar', 'Questions')}</span>
            <span className="bell-hint">{L('cavab agentin terminalına yazılır', "the answer is typed into the agent's terminal")}</span>
          </header>
          {questions.length === 0 && <p className="bell-empty">{L('Agentlər hələ heç nə soruşmayıb.', 'The agents have not asked anything yet.')}</p>}
          <ul className="bell-list">
            {questions.map((q) => (
              <QuestionItem key={q.id} question={q} onAnswer={onAnswer} onDismiss={onDismiss} />
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function QuestionItem({ question, onAnswer, onDismiss }: { question: Question; onAnswer: (id: string, answer: string) => void; onDismiss: (id: string) => void }) {
  const [text, setText] = useState('')
  const send = (answer: string) => answer.trim() && onAnswer(question.id, answer.trim())
  return (
    <li className="bell-item" data-testid="question">
      <div className="bell-from">
        <strong>{question.name}</strong>
        <span>{new Date(question.at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}</span>
        <button type="button" className="bell-dismiss" title={L('Cavabsız bağla', 'Close without answering')} aria-label={L('Cavabsız bağla', 'Close without answering')} onClick={() => onDismiss(question.id)}>
          <X size={12} />
        </button>
      </div>
      <p className="bell-text">{question.text}</p>
      {question.options.length > 0 && (
        <div className="bell-options">
          {question.options.map((option) => (
            <button key={option} type="button" className="chip-button" onClick={() => send(option)} data-testid="question-option">
              {option}
            </button>
          ))}
        </div>
      )}
      <form
        className="bell-answer"
        onSubmit={(event) => {
          event.preventDefault()
          send(text)
        }}
      >
        <input value={text} onChange={(event) => setText(event.target.value)} placeholder={L('Öz cavabın…', 'Your own answer…')} aria-label={L(`${question.name}-ə cavab`, `Answer to ${question.name}`)} data-testid="question-input" />
        <button type="submit" className="icon-button" disabled={!text.trim()} aria-label={L('Göndər', 'Send')} data-testid="question-send">
          <Send size={13} />
        </button>
      </form>
    </li>
  )
}
