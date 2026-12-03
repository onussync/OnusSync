import { ArrowRight, Mail } from 'lucide-react'
import { BRANDING } from '../config/branding'

export function FinalCta() {
  return (
    <section id="pricing" className="border-t border-line bg-canvas py-20 sm:py-24">
      <div id="get-started" data-reveal className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="relative overflow-hidden rounded-xl border border-line bg-surface px-6 py-14 text-ink  sm:px-12 sm:py-16 lg:px-16">

          <div className="relative mx-auto max-w-3xl text-center">
            <p className="text-xs font-semibold uppercase tracking-widest text-accent">
              Early access
            </p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight text-ink sm:text-4xl">
              Want to try {BRANDING.name} with your own documents?
            </h2>
            <p className="mt-4 text-base leading-relaxed text-ink-muted">
              {BRANDING.name} is still being built. Pricing will be published when it launches. Get in touch now for early access or updates.
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
              <a
                href={
                  BRANDING.dashboard.isExternalConfigured
                    ? BRANDING.dashboard.getStartedHref
                    : `mailto:${BRANDING.contactEmail}?subject=OnusSync%20Early%20Access`
                }
                className="group inline-flex items-center gap-2 rounded-lg bg-ink px-6 py-3.5 text-sm font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <span>Get Started</span>
                <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" />
              </a>

              <a
                href={`mailto:${BRANDING.contactEmail}?subject=OnusSync%20Inquiry`}
                className="inline-flex items-center gap-2 rounded-lg border border-line px-6 py-3.5 text-sm font-semibold text-ink transition-colors hover:border-ink-muted hover:bg-ink/5"
              >
                <Mail className="h-4 w-4 text-accent" />
                Contact Us
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
