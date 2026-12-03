import { AlertCircle, Bot, FileText, Loader2, RotateCcw, SendHorizontal } from 'lucide-react'
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import type { ChatMessage, PendingConsent } from '../../../chat-widget/src/chat/controller.ts'
import { describeAction } from '../../../chat-widget/src/chat/copy.ts'
import { parseMarkdown, type Inline } from '../../../chat-widget/src/ui/markdown.ts'
import {
  createHeroDemoHolder,
  DEFAULT_HERO_QUICK_REPLIES,
  DEFAULT_HERO_WELCOME,
  heroPresence,
  heroStatusBanner,
  IDLE_CHAT_STATE,
  isHandoffStatus,
} from '../chat/heroDemo.ts'
import { BRANDING } from '../config/branding.ts'
import { readOnusSyncWidgetConfig } from '../config/onussync.ts'

const MAX_MESSAGE_LENGTH = 4000

const TONE_DOT: Record<'online' | 'waiting' | 'offline', string> = {
  online: 'bg-emerald-400',
  waiting: 'bg-amber-400',
  offline: 'bg-slate-500',
}

const CONSENT_HEADINGS: Record<PendingConsent['scope'], string> = {
  lead_capture: 'Share your contact details?',
  appointment_booking: 'Request this appointment?',
}

const INERT_SUBSCRIBE = () => () => {}
const INERT_SNAPSHOT = () => IDLE_CHAT_STATE

function renderInline(nodes: Inline[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={index}>{node.text}</Fragment>
      case 'strong':
        return <strong key={index}>{renderInline(node.children)}</strong>
      case 'em':
        return <em key={index}>{renderInline(node.children)}</em>
      case 'code':
        return (
          <code key={index} className="rounded bg-navy-950/70 px-1 py-0.5 font-mono text-xs text-sky-200">
            {node.text}
          </code>
        )
      case 'link':
        return (
          <a
            key={index}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="text-electric-400 underline decoration-electric-400/60 underline-offset-2 hover:text-sky-300"
          >
            {renderInline(node.children)}
          </a>
        )
    }
  })
}

function MessageBody({ content, markdown }: { content: string; markdown: boolean }) {
  if (!markdown) {
    return <p className="whitespace-pre-wrap break-words">{content}</p>
  }

  return (
    <div className="space-y-1.5 break-words">
      {parseMarkdown(content).map((block, index) => {
        if (block.type === 'heading') {
          return (
            <p key={index} className="font-semibold text-white">
              {renderInline(block.children)}
            </p>
          )
        }
        if (block.type === 'paragraph') {
          return (
            <p key={index} className="whitespace-pre-wrap">
              {renderInline(block.children)}
            </p>
          )
        }
        const items = block.items.map((item, itemIndex) => (
          <li key={itemIndex}>{renderInline(item)}</li>
        ))
        return block.ordered ? (
          <ol key={index} start={block.start === 1 ? undefined : block.start} className="list-decimal space-y-1 pl-5">
            {items}
          </ol>
        ) : (
          <ul key={index} className="list-disc space-y-1 pl-5">
            {items}
          </ul>
        )
      })}
    </div>
  )
}

function authorLabel(message: ChatMessage, assistantName: string): string {
  if (message.role === 'user') return 'You'
  if (message.role === 'operator') return 'Team member'
  return assistantName
}

function ConsentBox({
  consent,
  disabled,
  onAccept,
  onDecline,
}: {
  consent: PendingConsent
  disabled: boolean
  onAccept: () => void
  onDecline: () => void
}) {
  const regionRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    regionRef.current?.focus()
  }, [consent])

  return (
    <div
      ref={regionRef}
      role="group"
      aria-labelledby="hero-consent-title"
      tabIndex={-1}
      className="rounded-xl border border-electric-400/35 bg-navy-900/95 p-3.5 text-xs text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-electric-400"
    >
      <p id="hero-consent-title" className="font-semibold text-white">
        {CONSENT_HEADINGS[consent.scope]}
      </p>
      <p data-testid="hero-consent-text" className="mt-1.5 leading-relaxed text-slate-300">
        {consent.text}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={onAccept}
          className="rounded-lg bg-electric-500 px-3 py-1.5 text-xs font-semibold text-navy-950 transition-colors hover:bg-electric-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          I agree
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onDecline}
          className="rounded-lg border border-slate-600 bg-navy-800 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-500 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          No thanks
        </button>
      </div>
    </div>
  )
}

/**
 * Interactive public website chatbot connected to the real OnusSync visitor widget API
 * (`/api/v1/widget`) via the shared `ChatController` state machine.
 */
export function HeroChatDemo() {
  const config = useMemo(() => readOnusSyncWidgetConfig(), [])
  const holder = useMemo(() => (config ? createHeroDemoHolder(config) : null), [config])

  useEffect(() => {
    if (!holder) return undefined
    return holder.attach()
  }, [holder])

  const state = useSyncExternalStore(
    holder ? holder.subscribe : INERT_SUBSCRIBE,
    holder ? holder.getSnapshot : INERT_SNAPSHOT,
  )

  const [draft, setDraft] = useState('')
  const logRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const hadConsent = useRef(false)

  useEffect(() => {
    const el = logRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [state.messages.length, state.sending, state.error, state.pendingConsent])

  useEffect(() => {
    if (state.pendingConsent) {
      hadConsent.current = true
    } else if (hadConsent.current) {
      hadConsent.current = false
      inputRef.current?.focus()
    }
  }, [state.pendingConsent])

  const configured = config !== null
  const assistantName = state.assistant?.displayName ?? `${BRANDING.name} Assistant`
  const welcomeMessage = state.assistant?.welcomeMessage ?? DEFAULT_HERO_WELCOME
  const presence = heroPresence(state, configured)
  const banner = heroStatusBanner(state)
  const inHandoff = isHandoffStatus(state.conversationStatus)
  const closed = state.conversationStatus === 'closed'
  const showQuickReplies =
    configured &&
    state.messages.length === 0 &&
    !state.sending &&
    !state.pendingConsent &&
    !inHandoff &&
    !closed
  const canStartNew = configured && (state.messages.length > 0 || closed)
  const canShowHandoffTool = configured && (state.messages.length > 0 || state.status === 'ready')

  const sendMessage = (rawContent: string) => {
    const controller = holder?.getController()
    const content = rawContent.trim()
    if (!configured || !controller || !content || state.sending || closed) return
    void controller.send(content)
    setDraft('')
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    sendMessage(draft)
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      sendMessage(draft)
    }
  }

  return (
    <section aria-labelledby="hero-chat-title" className="relative">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-6 rounded-[2rem] bg-gradient-to-br from-electric-400/20 via-indigo-500/15 to-transparent blur-2xl"
      />

      {/* Gradient border: 1px padding around the inner card. */}
      <div className="relative rounded-2xl bg-gradient-to-br from-electric-400/50 via-indigo-400/25 to-indigo-400/10 p-px shadow-2xl shadow-navy-950">
        <div className="overflow-hidden rounded-2xl bg-navy-850">
          {/* Chat header */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-400/15 px-3.5 py-3 sm:px-5">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-electric-400 to-indigo-600 text-white">
                <Bot className="h-4 w-4" aria-hidden="true" />
                <span
                  aria-hidden="true"
                  className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-navy-850 ${TONE_DOT[presence.tone]}`}
                />
              </span>
              <div className="min-w-0">
                <p id="hero-chat-title" className="truncate text-sm font-semibold text-white">
                  {assistantName}
                </p>
                <p className="truncate text-[11px] text-slate-400">
                  Answers from your business knowledge
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {canStartNew && (
                <button
                  type="button"
                  disabled={state.sending}
                  onClick={() => {
                    if (!state.sending) holder?.getController()?.startNewConversation()
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-700/80 bg-navy-900/90 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-electric-400/60 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>New chat</span>
                </button>
              )}
              <span className="whitespace-nowrap rounded-full border border-sky-400/30 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-300">
                {presence.label}
              </span>
            </div>
          </div>

          {banner && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-400/15 bg-navy-900/90 px-4 py-2 text-xs text-slate-300 sm:px-5"
            >
              <span>{banner}</span>
              {closed && configured && (
                <button
                  type="button"
                  disabled={state.sending}
                  onClick={() => {
                    if (!state.sending) holder?.getController()?.startNewConversation()
                  }}
                  className="font-semibold text-electric-400 underline underline-offset-2 hover:text-sky-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Start a new conversation
                </button>
              )}
            </div>
          )}

          {/* Conversation log */}
          <div
            ref={logRef}
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            aria-label="Chat conversation"
            className="flex h-[280px] flex-col gap-3 overflow-y-auto overscroll-contain px-3.5 py-3.5 sm:h-[340px] sm:px-5 sm:py-4"
          >
            {!configured ? (
              <div
                role="status"
                className="my-auto rounded-xl border border-slate-700/80 bg-navy-900/80 p-4 text-center text-sm text-slate-300"
              >
                Live chat demo is currently unavailable in this environment.
              </div>
            ) : (
              <>
                <div className="max-w-[92%] rounded-2xl rounded-bl-md border border-indigo-400/20 bg-navy-800/90 px-3.5 py-2.5 text-sm leading-relaxed text-slate-100">
                  <span className="mb-1 block text-[11px] font-semibold tracking-wide text-electric-400">
                    {assistantName}
                  </span>
                  <MessageBody content={welcomeMessage} markdown />
                </div>

                {state.status === 'starting' && (
                  <p role="status" className="text-xs text-slate-400">
                    Connecting to assistant…
                  </p>
                )}

                {state.messages.map((message) => {
                  const isUser = message.role === 'user'
                  const isFailed = message.local === 'failed'
                  return (
                    <div
                      key={message.id}
                      data-role={message.role}
                      aria-busy={message.local === 'sending' || undefined}
                      className={
                        isUser
                          ? `ml-auto max-w-[85%] animate-fade-up rounded-2xl rounded-br-md bg-indigo-600 px-3.5 py-2.5 text-sm text-white shadow-sm ${
                              isFailed ? 'opacity-75 ring-2 ring-rose-400/70' : ''
                            }`
                          : 'max-w-[92%] animate-fade-up rounded-2xl rounded-bl-md border border-indigo-400/20 bg-navy-800/90 px-3.5 py-2.5 text-sm leading-relaxed text-slate-100'
                      }
                    >
                      <span
                        className={`mb-1 block text-[11px] font-semibold tracking-wide ${
                          isUser ? 'text-indigo-100/80' : 'text-electric-400'
                        }`}
                      >
                        {authorLabel(message, assistantName)}
                      </span>

                      <MessageBody content={message.content} markdown={!isUser} />

                      {isFailed && (
                        <p className="mt-1 text-xs font-medium text-rose-200">Not sent.</p>
                      )}

                      {message.citations.length > 0 && (
                        <ul
                          aria-label="Sources"
                          className="mt-2 flex flex-wrap gap-1.5"
                        >
                          {message.citations.map((citation) => (
                            <li
                              key={citation.sourceId}
                              className="inline-flex max-w-full items-center gap-1 rounded-md border border-sky-400/25 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-300"
                            >
                              <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span className="truncate">{citation.title}</span>
                            </li>
                          ))}
                        </ul>
                      )}

                      {message.actions.map((action, index) => {
                        const text = describeAction(action)
                        return text ? (
                          <p key={`${action.toolName}-${index}`} className="mt-1.5 text-xs text-sky-200">
                            {text}
                          </p>
                        ) : null
                      })}
                    </div>
                  )
                })}

                {state.sending && !inHandoff && (
                  <div
                    role="status"
                    className="inline-flex items-center gap-2 self-start rounded-xl border border-indigo-400/20 bg-navy-950/80 px-3 py-2 text-xs text-slate-300"
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-electric-400 motion-reduce:animate-none" aria-hidden="true" />
                    <span>{assistantName} is thinking…</span>
                  </div>
                )}

                {state.notice && (
                  <p role="status" className="rounded-lg border border-indigo-400/20 bg-navy-900/80 px-3 py-2 text-xs text-slate-300">
                    {state.notice}
                  </p>
                )}

                {state.error && (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-400/35 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200"
                  >
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" aria-hidden="true" />
                      <p className="flex-1">{state.error.message}</p>
                    </div>
                    {state.error.retryable && (
                      <div className="mt-2">
                        <button
                          type="button"
                          disabled={state.sending}
                          onClick={() => void holder?.getController()?.retry()}
                          className="rounded-lg border border-rose-300/40 bg-rose-900/50 px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-rose-800/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Retry
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {state.pendingConsent && (
                  <ConsentBox
                    consent={state.pendingConsent}
                    disabled={state.sending}
                    onAccept={() => void holder?.getController()?.acceptConsent()}
                    onDecline={() => holder?.getController()?.declineConsent()}
                  />
                )}

                {showQuickReplies && (
                  <div role="group" aria-label="Suggested questions" className="mt-auto flex flex-wrap gap-2 pt-1">
                    {DEFAULT_HERO_QUICK_REPLIES.map((reply) => (
                      <button
                        key={reply}
                        type="button"
                        onClick={() => sendMessage(reply)}
                        className="max-w-full rounded-2xl border border-electric-400/40 bg-navy-900/70 px-3 py-1.5 text-left text-xs font-medium text-electric-400 transition-colors hover:border-electric-400 hover:bg-electric-400/10 hover:text-sky-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400"
                      >
                        {reply}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Interactive composer */}
          <div className="border-t border-indigo-400/15 px-4 py-3 sm:px-5">
            <form onSubmit={onSubmit} className="flex items-end gap-2 rounded-2xl border border-slate-700/80 bg-navy-950/80 py-1.5 pl-4 pr-1.5 focus-within:border-electric-400/60">
              <label htmlFor="hero-chat-input" className="sr-only">
                Message
              </label>
              <textarea
                id="hero-chat-input"
                ref={inputRef}
                value={draft}
                rows={1}
                maxLength={MAX_MESSAGE_LENGTH}
                disabled={!configured || closed}
                placeholder={
                  !configured
                    ? 'Chat demo unavailable'
                    : inHandoff
                      ? 'Write to the team…'
                      : 'Ask a question…'
                }
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onInputKeyDown}
                className="max-h-24 min-w-0 flex-1 resize-none bg-transparent py-1 text-base text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm"
              />
              <button
                type="submit"
                aria-label="Send message"
                disabled={!configured || state.sending || closed || !draft.trim()}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white transition-colors hover:bg-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {state.sending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                ) : (
                  <SendHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </form>

            {canShowHandoffTool && (
              <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                {state.conversationStatus === 'pending_human' ? (
                  <button
                    type="button"
                    disabled={state.returningToAi}
                    onClick={() => void holder?.getController()?.continueWithAi()}
                    className="font-medium text-electric-400 hover:text-sky-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400 disabled:opacity-50"
                  >
                    {state.returningToAi ? 'Returning to AI…' : 'Continue with AI'}
                  </button>
                ) : !inHandoff && !closed ? (
                  <button
                    type="button"
                    disabled={state.requestingHandoff}
                    onClick={() => void holder?.getController()?.requestHandoff()}
                    className="font-medium text-slate-300 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400 disabled:opacity-50"
                  >
                    {state.requestingHandoff ? 'Contacting the team…' : 'Talk to a person'}
                  </button>
                ) : (
                  <span />
                )}
                <span>Powered by {BRANDING.name}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
