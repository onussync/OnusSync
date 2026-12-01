import { Bot, Check, Database, FileText, Loader2, SendHorizontal, Wrench } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BRANDING } from '../config/branding'
import { HERO_CHAT_DEMO } from '../data/landing'

/** Ordered stages of the scripted conversation. Rendering checks "has this stage been reached". */
const STAGES = ['typing', 'retrieving', 'retrieved', 'calling-tool', 'tool-done', 'streaming', 'done'] as const
type Stage = (typeof STAGES)[number]

interface DemoState {
  stage: Stage
  /** Characters revealed so far; only meaningful while typing or streaming. */
  chars: number
}

const INITIAL_STATE: DemoState = { stage: 'typing', chars: 0 }
const FINAL_STATE: DemoState = { stage: 'done', chars: HERO_CHAT_DEMO.reply.length }

/** Pure timeline: the next state and how long to wait before showing it. */
function nextStep({ stage, chars }: DemoState): { next: DemoState; delayMs: number } {
  const { customerMessage, reply } = HERO_CHAT_DEMO
  switch (stage) {
    case 'typing':
      return chars < customerMessage.length
        ? { next: { stage, chars: chars + 1 }, delayMs: 32 }
        : { next: { stage: 'retrieving', chars: 0 }, delayMs: 450 }
    case 'retrieving':
      return { next: { stage: 'retrieved', chars: 0 }, delayMs: 1100 }
    case 'retrieved':
      return { next: { stage: 'calling-tool', chars: 0 }, delayMs: 550 }
    case 'calling-tool':
      return { next: { stage: 'tool-done', chars: 0 }, delayMs: 1100 }
    case 'tool-done':
      return { next: { stage: 'streaming', chars: 0 }, delayMs: 500 }
    case 'streaming':
      return chars < reply.length
        ? { next: { stage, chars: Math.min(chars + 3, reply.length) }, delayMs: 30 }
        : { next: FINAL_STATE, delayMs: 0 }
    case 'done':
      return { next: INITIAL_STATE, delayMs: 6000 }
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  return reduced
}

/** Tracks whether the element is on screen, so the animation pauses when scrolled away. */
function useIsVisible<T extends Element>() {
  const ref = useRef<T>(null)
  const [visible, setVisible] = useState(true)

  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return { ref, visible }
}

function Caret() {
  return <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] bg-electric-400 animate-caret" />
}

function TraceRow({
  icon,
  pending,
  label,
  children,
}: {
  icon: ReactNode
  pending: boolean
  label: string
  children?: ReactNode
}) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-indigo-400/15 bg-navy-950/70 px-3 py-2 animate-fade-up">
      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-indigo-500/15 text-electric-400">
        {icon}
      </span>
      <div className="min-w-0 flex-1 text-xs">
        <div className="flex items-center gap-1.5 font-medium text-slate-200">
          {pending ? (
            <Loader2 className="h-3 w-3 animate-spin text-slate-400" />
          ) : (
            <Check className="h-3 w-3 text-emerald-400" />
          )}
          <span>{label}</span>
        </div>
        {!pending && children}
      </div>
    </div>
  )
}

/**
 * Animated, scripted chat that shows what the assistant does behind one answer:
 * retrieve grounded knowledge, call a scoped tool, then reply with a citation.
 * Users who prefer reduced motion see the finished conversation without animation.
 */
export function HeroChatDemo() {
  const reducedMotion = usePrefersReducedMotion()
  const { ref, visible } = useIsVisible<HTMLDivElement>()
  const [state, setState] = useState<DemoState>(INITIAL_STATE)

  useEffect(() => {
    if (reducedMotion || !visible) return
    const { next, delayMs } = nextStep(state)
    const timer = window.setTimeout(() => setState(next), delayMs)
    return () => window.clearTimeout(timer)
  }, [state, reducedMotion, visible])

  const { stage, chars } = reducedMotion ? FINAL_STATE : state
  const reached = (target: Stage) => STAGES.indexOf(stage) >= STAGES.indexOf(target)
  const demo = HERO_CHAT_DEMO

  return (
    <div ref={ref} className="relative">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-6 rounded-[2rem] bg-gradient-to-br from-electric-400/20 via-indigo-500/15 to-transparent blur-2xl"
      />

      <p className="sr-only">
        Sample conversation: a customer asks to move a booking to Friday. The {BRANDING.name}{' '}
        assistant searches the business knowledge base, checks availability with a tool, and
        replies with an answer that cites the booking policy.
      </p>

      {/* Gradient border: 1px padding around the inner card. */}
      <div
        aria-hidden="true"
        className="relative rounded-2xl bg-gradient-to-br from-electric-400/50 via-indigo-400/25 to-indigo-400/10 p-px shadow-2xl shadow-navy-950"
      >
        <div className="overflow-hidden rounded-2xl bg-navy-850">
          {/* Chat header */}
          <div className="flex items-center justify-between gap-3 border-b border-indigo-400/15 px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2.5">
              <span className="relative flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-electric-400 to-indigo-600 text-white">
                <Bot className="h-4 w-4" />
                <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-navy-850 bg-emerald-400" />
              </span>
              <div>
                <p className="text-sm font-semibold text-white">{BRANDING.name} Assistant</p>
                <p className="text-[11px] text-slate-400">Answers from your business knowledge</p>
              </div>
            </div>
            <span className="shrink-0 whitespace-nowrap rounded-full border border-sky-400/30 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-300">
              Sample chat
            </span>
          </div>

          {/* Conversation */}
          <div className="flex min-h-[424px] flex-col gap-3 px-4 py-4 sm:min-h-[372px] sm:px-5">
            {reached('retrieving') && (
              <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-indigo-600 px-3.5 py-2.5 text-sm text-white animate-fade-up">
                {demo.customerMessage}
              </div>
            )}

            {reached('retrieving') && (
              <TraceRow
                icon={<Database className="h-3.5 w-3.5" />}
                pending={!reached('retrieved')}
                label={reached('retrieved') ? demo.retrieval.label : 'Searching knowledge base…'}
              >
                <p className="mt-1 flex items-center gap-1 truncate text-slate-400">
                  <FileText className="h-3 w-3 shrink-0" />
                  <span className="truncate">{demo.retrieval.source}</span>
                </p>
              </TraceRow>
            )}

            {reached('calling-tool') && (
              <TraceRow
                icon={<Wrench className="h-3.5 w-3.5" />}
                pending={!reached('tool-done')}
                label={`Tool: ${demo.toolCall.name}(${demo.toolCall.args})`}
              >
                <p className="mt-1 text-slate-400">{demo.toolCall.result}</p>
              </TraceRow>
            )}

            {reached('streaming') && (
              <div className="max-w-[92%] animate-fade-up">
                <div className="rounded-2xl rounded-bl-md border border-indigo-400/20 bg-navy-800/90 px-3.5 py-2.5 text-sm leading-relaxed text-slate-100">
                  {stage === 'streaming' ? demo.reply.slice(0, chars) : demo.reply}
                  {stage === 'streaming' && <Caret />}
                </div>
                {stage === 'done' && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 animate-fade-up">
                    <span className="inline-flex items-center gap-1 rounded-md border border-sky-400/25 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                      <FileText className="h-3 w-3" />
                      {demo.citation}
                    </span>
                  </div>
                )}
              </div>
            )}

            {stage === 'done' && (
              <div className="flex flex-wrap gap-2 animate-fade-up">
                {demo.quickReplies.map((reply) => (
                  <span
                    key={reply}
                    className="rounded-full border border-electric-400/40 px-3 py-1 text-xs font-medium text-electric-400"
                  >
                    {reply}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Input bar: shows the customer typing before the message is sent. */}
          <div className="border-t border-indigo-400/15 px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2 rounded-full border border-slate-700/80 bg-navy-950/80 py-2 pl-4 pr-2">
              <span className="min-w-0 flex-1 truncate text-sm">
                {stage === 'typing' ? (
                  <span className="text-slate-100">
                    {demo.customerMessage.slice(0, chars)}
                    <Caret />
                  </span>
                ) : (
                  <span className="text-slate-500">Ask anything…</span>
                )}
              </span>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white">
                <SendHorizontal className="h-3.5 w-3.5" />
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
