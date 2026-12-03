import {
  Bot,
  Building2,
  Check,
  FileText,
  GraduationCap,
  HeartPulse,
  Hotel,
  ShoppingBag,
  type LucideIcon,
} from 'lucide-react'
import { useRef, useState, type KeyboardEvent } from 'react'
import { BRANDING } from '../config/branding'
import { INDUSTRY_SOLUTIONS } from '../data/landing'

const INDUSTRY_ICONS: Record<string, LucideIcon> = {
  hospitality: Hotel,
  healthcare: HeartPulse,
  retail: ShoppingBag,
  education: GraduationCap,
  other: Building2,
}

const PANEL_ID = 'industry-panel'
const tabId = (id: string) => `industry-tab-${id}`

/** Index of the tab a key press should move to, or null for keys the tablist ignores. */
function targetTabIndex(key: string, current: number, last: number): number | null {
  switch (key) {
    case 'ArrowRight':
      return current === last ? 0 : current + 1
    case 'ArrowLeft':
      return current === 0 ? last : current - 1
    case 'Home':
      return 0
    case 'End':
      return last
    default:
      return null
  }
}

export function IndustrySolutions() {
  const [selectedId, setSelectedId] = useState(INDUSTRY_SOLUTIONS[0].id)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const activeIndex = Math.max(
    0,
    INDUSTRY_SOLUTIONS.findIndex((item) => item.id === selectedId),
  )
  const active = INDUSTRY_SOLUTIONS[activeIndex]
  const ActiveIcon = INDUSTRY_ICONS[active.id] ?? Building2

  // Roving focus (WAI-ARIA tabs pattern): arrows/Home/End move selection and focus together.
  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = targetTabIndex(event.key, activeIndex, INDUSTRY_SOLUTIONS.length - 1)
    if (next === null) return
    event.preventDefault()
    setSelectedId(INDUSTRY_SOLUTIONS[next].id)
    tabRefs.current[next]?.focus()
  }

  return (
    <section id="solutions" className="border-t border-line bg-canvas py-20 sm:py-24">
      <div data-reveal className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            Industry Solutions
          </p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-ink sm:text-4xl">
            Made for teams that answer the same questions every day
          </h2>
          <p className="mt-4 text-base text-ink-muted">
            Each workspace follows your own policies, wording, and rules for passing a conversation to staff.
          </p>
        </div>

        {/* Industry selector tabs */}
        <div
          role="tablist"
          aria-label="Industry solutions"
          onKeyDown={onTabKeyDown}
          className="mt-10 flex flex-wrap gap-2.5"
        >
          {INDUSTRY_SOLUTIONS.map((solution, index) => {
            const Icon = INDUSTRY_ICONS[solution.id] ?? Building2
            const isSelected = index === activeIndex
            return (
              <button
                key={solution.id}
                ref={(element) => {
                  tabRefs.current[index] = element
                }}
                id={tabId(solution.id)}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={PANEL_ID}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => setSelectedId(solution.id)}
                className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:px-4 sm:py-2.5 sm:text-sm ${
                  isSelected
                    ? 'border-ink bg-ink text-canvas'
                    : 'border-line bg-surface text-ink-muted hover:border-ink-muted hover:text-ink'
                }`}
              >
                <Icon
                  className={`h-4 w-4 ${isSelected ? 'text-canvas' : 'text-accent'}`}
                />
                <span>{solution.industry}</span>
              </button>
            )
          })}
        </div>

        {/* Active industry panel */}
        <div
          id={PANEL_ID}
          role="tabpanel"
          aria-labelledby={tabId(active.id)}
          tabIndex={0}
          className="mt-8 rounded-xl border border-line bg-surface p-6   focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:p-8 lg:p-10"
        >
          {/* key re-mounts the content so the fade plays on every tab change */}
          <div key={active.id} className="grid items-center gap-8 animate-fade-up lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-6">
              <div className="inline-flex items-center gap-2.5">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-canvas">
                  <ActiveIcon className="h-5 w-5" />
                </span>
                <h3 className="text-2xl font-bold text-ink">{active.industry}</h3>
              </div>

              <p className="mt-4 text-base leading-relaxed text-ink-muted">{active.summary}</p>

              <ul className="mt-6 space-y-3">
                {active.useCases.map((useCase) => (
                  <li key={useCase} className="flex items-start gap-3 text-sm text-ink">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                    <span>{useCase}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Sample conversation for this industry */}
            <figure className="min-w-0 overflow-hidden rounded-xl border border-line bg-surface   lg:col-span-6">
              <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-canvas">
                    <Bot className="h-3.5 w-3.5" />
                  </span>
                  <span className="text-xs font-semibold text-ink">
                    {BRANDING.name} Assistant
                  </span>
                </div>
                <span className="whitespace-nowrap rounded-md border border-line bg-accent/10 px-2.5 py-0.5 text-[10px] font-medium text-accent">
                  Illustrative example
                </span>
              </div>

              <div className="space-y-3.5 p-4 sm:p-5">
                <p className="ml-auto max-w-[85%] rounded-xl rounded-br-md bg-accent px-3.5 py-2.5 text-sm text-canvas">
                  <span className="sr-only">Customer: </span>
                  {active.examplePrompt}
                </p>
                <div className="max-w-[92%]">
                  <p className="rounded-xl rounded-bl-md border border-line bg-surface px-3.5 py-2.5 text-sm leading-relaxed text-ink">
                    <span className="sr-only">Assistant: </span>
                    {active.exampleReply}
                  </p>
                  <p className="mt-2 inline-flex items-center gap-1 rounded-md border border-line bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
                    <FileText className="h-3 w-3" />
                    <span className="sr-only">Source: </span>
                    {active.exampleSource}
                  </p>
                </div>
              </div>

              <figcaption className="border-t border-line bg-surface px-4 py-2.5 text-[11px] text-ink-muted">
                Answered from tenant-specific knowledge, with escalation rules applied.
              </figcaption>
            </figure>
          </div>
        </div>
      </div>
    </section>
  )
}
