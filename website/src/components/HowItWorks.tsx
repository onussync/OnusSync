import { BookOpen, Check, Cog, Link2, Zap, type LucideIcon } from 'lucide-react'
import { WORKFLOW_STEPS } from '../data/landing'

const STEP_ICONS: LucideIcon[] = [BookOpen, Cog, Link2, Zap]

/**
 * Four-step timeline. Vertical below lg (line runs down the left through each node),
 * horizontal at lg (line runs from each node to the next column's node).
 */
export function HowItWorks() {
  return (
    <section id="how-it-works" className="border-y border-line bg-surface py-20 sm:py-24">
      <div data-reveal className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            How It Works
          </p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-ink sm:text-4xl">
            From your documents to live answers
          </h2>
          <p className="mt-4 text-base text-ink-muted">
            Four steps from upload to a working assistant on your site.
          </p>
        </div>

        <ol className="mx-auto mt-14 grid max-w-2xl gap-6 lg:max-w-none lg:grid-cols-4 lg:gap-6">
          {WORKFLOW_STEPS.map((item, index) => {
            const Icon = STEP_ICONS[index] ?? Zap
            const isLast = index === WORKFLOW_STEPS.length - 1
            return (
              <li key={item.step} className="relative flex flex-col pl-16 lg:pl-0">
                {/* Connector to the next step: down (mobile) or across the gap (lg). */}
                {!isLast && (
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-6 left-6 top-12 w-px bg-line lg:-right-6 lg:bottom-auto lg:left-12 lg:top-6 lg:h-px lg:w-auto"
                  />
                )}

                <span className="absolute left-0 top-0 z-10 flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-surface text-accent lg:relative">
                  <Icon className="h-5 w-5" />
                </span>

                <div className="flex flex-1 flex-col rounded-xl border border-line bg-surface p-5 transition-colors hover:border-line lg:mt-5">
                  <p className="font-display text-xs font-bold uppercase tracking-widest text-accent">
                    Step {item.step}
                  </p>
                  <h3 className="mt-1.5 text-lg font-bold text-ink">{item.title}</h3>
                  <p className="mt-2 flex-1 text-sm leading-relaxed text-ink-muted">
                    {item.description}
                  </p>
                  <span className="mt-4 inline-flex w-fit items-center gap-1.5 rounded-md border border-line bg-accent/10 px-2.5 py-1 text-xs font-semibold text-accent">
                    <Check className="h-3.5 w-3.5" />
                    {item.detail}
                  </span>
                </div>
              </li>
            )
          })}
        </ol>
      </div>
    </section>
  )
}
