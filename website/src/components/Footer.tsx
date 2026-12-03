import { ArrowUp, Mail, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { BRANDING } from '../config/branding'
import { NAV_ITEMS } from '../data/landing'
import { Logo } from './Logo'

type LegalModalType = 'privacy' | 'terms' | null

export function Footer() {
  const [legalModal, setLegalModal] = useState<LegalModalType>(null)

  useEffect(() => {
    if (!legalModal) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLegalModal(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [legalModal])

  return (
    <footer className="border-t border-line bg-surface text-ink-muted">
      <div className="mx-auto max-w-7xl px-4 pb-20 pt-14 sm:px-6 sm:pb-14 lg:px-8">
        <div className="grid gap-10 md:grid-cols-12">
          {/* Brand */}
          <div className="md:col-span-5">
            <Logo variant="auto" />
            <p className="mt-3 text-sm font-medium text-accent">{BRANDING.tagline}</p>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-ink-muted">
              An AI assistant that answers customers from your own documents.
            </p>
          </div>

          {/* Product links */}
          <div className="md:col-span-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">Product</h3>
            <ul className="mt-4 space-y-2.5 text-sm">
              {NAV_ITEMS.map((item) => (
                <li key={item.href}>
                  <a
                    href={item.href}
                    className="text-ink-muted transition-colors hover:text-ink"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
              <li>
                <a
                  href="#how-it-works"
                  className="text-ink-muted transition-colors hover:text-ink"
                >
                  How It Works
                </a>
              </li>
              <li>
                <a href="#preview" className="text-ink-muted transition-colors hover:text-ink">
                  Product Preview
                </a>
              </li>
            </ul>
          </div>

          {/* Contact & Legal */}
          <div className="md:col-span-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">Contact</h3>
            <div className="mt-4 space-y-3 text-sm">
              <a
                href={`mailto:${BRANDING.contactEmail}`}
                className="inline-flex items-center gap-2 text-ink-muted transition-colors hover:text-ink"
              >
                <Mail className="h-4 w-4 text-accent" />
                <span>{BRANDING.contactEmail}</span>
              </a>
              <p className="text-xs text-ink-muted">
                Questions about early access, architecture, or partnerships? Reach out by email.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-12 flex flex-col items-start justify-between gap-4 border-t border-line pt-8 text-xs text-ink-muted sm:flex-row sm:items-center">
          <p>
            &copy; {new Date().getFullYear()} {BRANDING.name}. All rights reserved.
          </p>
          <div className="flex flex-wrap items-center gap-6">
            <button
              type="button"
              onClick={() => setLegalModal('privacy')}
              className="transition-colors hover:text-ink"
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => setLegalModal('terms')}
              className="transition-colors hover:text-ink"
            >
              Terms of Service
            </button>
            <a
              href="#home"
              className="inline-flex items-center gap-1 transition-colors hover:text-accent"
            >
              <span>Back to top</span>
              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>

      {/* Lightweight modal for Privacy & Terms on the single Home Page */}
      {legalModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="legal-modal-title"
          onClick={() => setLegalModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/80 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-lg animate-fade-up rounded-xl border border-line bg-surface p-6 text-ink "
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h4 id="legal-modal-title" className="text-lg font-bold text-ink">
                {legalModal === 'privacy' ? 'Privacy Policy' : 'Terms of Service'}
              </h4>
              <button
                type="button"
                onClick={() => setLegalModal(null)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-ink-muted hover:bg-line hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-sm leading-relaxed text-ink-muted">
              {legalModal === 'privacy' ? (
                <>
                  <p>
                    This public {BRANDING.name} website does not collect personal data or run
                    third-party advertising trackers.
                  </p>
                  <p>
                    If you contact us at{' '}
                    <a
                      href={`mailto:${BRANDING.contactEmail}`}
                      className="text-accent underline"
                    >
                      {BRANDING.contactEmail}
                    </a>
                    , your message is used solely to respond to your inquiry. Full platform
                    privacy terms will accompany dashboard onboarding.
                  </p>
                </>
              ) : (
                <>
                  <p>
                    {BRANDING.name} is an evolving AI-powered business automation and customer
                    engagement platform. Features marked as Planned or In Development represent
                    active roadmap items rather than currently available services.
                  </p>
                  <p>
                    For early access inquiries or terms questions, contact{' '}
                    <a
                      href={`mailto:${BRANDING.contactEmail}`}
                      className="text-accent underline"
                    >
                      {BRANDING.contactEmail}
                    </a>
                    .
                  </p>
                </>
              )}
            </div>
            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setLegalModal(null)}
                className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-canvas hover:opacity-85"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </footer>
  )
}
