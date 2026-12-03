import { BookOpen, Check, Cog, Link2, Zap, type LucideIcon } from 'lucide-react'
import { WORKFLOW_STEPS } from '../data/landing'

const STEP_ICONS: LucideIcon[] = [BookOpen, Cog, Link2, Zap]

/**
 * Four-step timeline. Vertical below lg (line runs down the left through each node),
 * horizontal at lg (line runs from each node to the next column's node).
 */
export function HowItWorks() {
  return (
    <section id="how-it-works" className="border-y border-indigo-400/15 bg-navy-950 py-20 sm:py-24">
      <div data-reveal className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-xs font-semibold uppercase tracking-widest text-electric-400">
            How It Works
          </p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            From business knowledge to automated workflows
          </h2>
          <p className="mt-4 text-base text-slate-300">
            A clear four-step lifecycle to ground your assistant, connect approved tools, and scale
            customer operations safely.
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
                    className="absolute -bottom-6 left-6 top-12 w-px bg-gradient-to-b from-electric-400/60 to-indigo-400/20 lg:-right-6 lg:bottom-auto lg:left-12 lg:top-6 lg:h-px lg:w-auto lg:bg-gradient-to-r"
                  />
                )}

                <span className="absolute left-0 top-0 z-10 flex h-12 w-12 items-center justify-center rounded-2xl border border-electric-400/40 bg-navy-900 text-electric-400 shadow-glow-sm lg:relative">
                  <Icon className="h-5 w-5" />
                </span>

                <div className="flex flex-1 flex-col rounded-2xl border border-indigo-400/15 bg-navy-900/75 p-5 transition-colors hover:border-electric-400/35 lg:mt-5">
                  <p className="font-display text-xs font-bold uppercase tracking-widest text-indigo-300">
                    Step {item.step}
                  </p>
                  <h3 className="mt-1.5 text-lg font-bold text-white">{item.title}</h3>
                  <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-300">
                    {item.description}
                  </p>
                  <span className="mt-4 inline-flex w-fit items-center gap-1.5 rounded-full border border-sky-400/25 bg-sky-500/10 px-2.5 py-1 text-xs font-semibold text-sky-300">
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
