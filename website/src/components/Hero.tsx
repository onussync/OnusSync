import { ArrowRight, ChevronDown, Database, Lock, ShieldCheck } from 'lucide-react'
import { BRANDING } from '../config/branding'
import { HeroChatDemo } from './HeroChatDemo'

const TRUST_PILLARS = [
  { icon: ShieldCheck, label: 'Multi-tenant isolation' },
  { icon: Database, label: 'Source-grounded RAG' },
  { icon: Lock, label: 'Controlled tool execution' },
] as const

export function Hero() {
  return (
    <section
      id="home"
      className="relative overflow-hidden bg-navy-950 pb-20 pt-28 text-white sm:pb-24 sm:pt-32 lg:pb-28 lg:pt-36"
    >
      {/* Subtle cosmic radial glow & perspective grid */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 left-1/2 h-[540px] w-[900px] -translate-x-1/2 rounded-full bg-indigo-600/18 blur-3xl animate-pulse-glow"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 right-1/4 h-[340px] w-[340px] rounded-full bg-sky-500/10 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgba(99,102,241,0.045)_1px,transparent_1px),linear-gradient(to_bottom,rgba(99,102,241,0.045)_1px,transparent_1px)] bg-[size:52px_52px]"
      />

      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-10">
          {/* Left column: headline and CTAs */}
          <div className="min-w-0 lg:col-span-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-indigo-400/25 bg-navy-800/90 px-3.5 py-1.5 text-xs font-semibold tracking-wide text-slate-200 shadow-sm">
              <span className="h-2 w-2 rounded-full bg-electric-400 shadow-glow-dot" />
              <span>{BRANDING.tagline}</span>
            </div>

            <h1 className="mt-6 text-4xl font-extrabold tracking-tight text-white sm:text-5xl lg:text-[3.4rem] lg:leading-[1.08]">
              AI-Powered Business Automation &amp;{' '}
              <span className="bg-gradient-to-r from-electric-400 via-sky-300 to-indigo-400 bg-clip-text text-transparent">
                Customer Engagement
              </span>
            </h1>

            <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-300 sm:text-lg">
              {BRANDING.name} brings together grounded RAG knowledge bases, configurable AI
              assistants, and tool-connected workflows in a multi-tenant platform built for real
              business operations.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3.5">
              <a
                href={BRANDING.dashboard.getStartedHref}
                className="group inline-flex items-center gap-2 rounded-full bg-white px-7 py-3.5 text-sm font-semibold text-navy-900 shadow-lg shadow-navy-950/60 transition-all hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400"
              >
                <span>Get Started</span>
                <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" />
              </a>
              <a
                href="#how-it-works"
                className="group inline-flex items-center gap-2 rounded-full border border-indigo-400/30 bg-navy-800/80 px-7 py-3.5 text-sm font-semibold text-slate-200 transition-colors hover:border-electric-400/60 hover:bg-navy-800 hover:text-white"
              >
                <span>See How It Works</span>
                <ChevronDown className="h-4 w-4 text-slate-400 transition-transform duration-150 group-hover:translate-y-0.5 group-hover:text-electric-400" />
              </a>
            </div>

            <ul
              aria-label="Platform foundations"
              className="mt-7 flex flex-wrap items-center gap-2.5"
            >
              {TRUST_PILLARS.map(({ icon: Icon, label }) => (
                <li
                  key={label}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-navy-900/90 px-3 py-1.5 text-xs font-medium text-slate-300"
                >
                  <Icon className="h-3.5 w-3.5 text-electric-400" aria-hidden="true" />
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
