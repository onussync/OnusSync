import { ArrowRight, ChevronDown, Database, Lock, ShieldCheck } from 'lucide-react'
import { BRANDING } from '../config/branding'
import { HeroChatDemo } from './HeroChatDemo'

const TRUST_PILLARS = [
  { icon: ShieldCheck, label: 'Each business kept separate' },
  { icon: Database, label: 'Answers cite sources' },
  { icon: Lock, label: 'Actions need permission' },
] as const

export function Hero() {
  return (
    <section
      id="home"
      className="relative overflow-hidden border-b border-line bg-canvas pb-20 pt-28 text-ink sm:pb-24 sm:pt-32 lg:pb-28 lg:pt-36"
    >
      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-10">
          {/* Left column: headline and CTAs */}
          <div className="min-w-0 lg:col-span-6">
            <div className="inline-flex items-center gap-2 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-semibold tracking-wide text-ink-muted">
              <span className="h-2 w-2 rounded-full bg-accent" />
              <span>{BRANDING.tagline}</span>
            </div>

            <h1 className="mt-6 text-4xl font-extrabold tracking-tight text-ink sm:text-5xl lg:text-[3.4rem] lg:leading-[1.08]">
              An assistant that answers customers{' '}
              <span className="text-accent">from your own documents</span>
            </h1>

            <p className="mt-5 max-w-xl text-base leading-relaxed text-ink-muted sm:text-lg">
              {BRANDING.name} reads your policies, FAQs, and service guides, then answers
              questions on your website. It shows its sources, stays within your rules, and hands
              over to a person when it should.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3.5">
              <a
                href={BRANDING.dashboard.getStartedHref}
                className="group inline-flex items-center gap-2 rounded-lg bg-ink px-6 py-3.5 text-sm font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <span>Get Started</span>
                <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" />
              </a>
              <a
                href="#how-it-works"
                className="group inline-flex items-center gap-2 rounded-lg border border-line px-6 py-3.5 text-sm font-semibold text-ink transition-colors hover:border-ink-muted hover:bg-ink/5"
              >
                <span>See How It Works</span>
                <ChevronDown className="h-4 w-4 text-ink-muted transition-transform duration-150 group-hover:translate-y-0.5" />
              </a>
            </div>

            <ul
              aria-label="Platform foundations"
              className="mt-7 flex flex-wrap items-center gap-2.5"
            >
              {TRUST_PILLARS.map(({ icon: Icon, label }) => (
                <li
                  key={label}
                  className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted"
                >
                  <Icon className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>{label}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* Right column: live interactive assistant demo */}
          <div className="min-w-0 lg:col-span-6">
            <HeroChatDemo />
          </div>
        </div>
      </div>
    </section>
  )
}
