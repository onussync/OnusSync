import { Menu, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { BRANDING } from '../config/branding'
import { NAV_ITEMS } from '../data/landing'
import { Logo } from './Logo'

const SECTION_IDS = NAV_ITEMS.map((item) => item.href.replace('#', '')).filter(Boolean)

export function Header() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [activeSection, setActiveSection] = useState<string>('home')
  const [isScrolled, setIsScrolled] = useState(false)

  const closeMenu = () => setMobileOpen(false)

  useEffect(() => {
    const onScroll = () => {
      setIsScrolled(window.scrollY > 24)
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    if (!('IntersectionObserver' in window)) return

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.target.id) {
            setActiveSection(entry.target.id)
          }
        }
      },
      { rootMargin: '-35% 0px -55% 0px' },
    )

    for (const id of SECTION_IDS) {
      const el = document.getElementById(id)
      if (el) observer.observe(el)
    }

    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!mobileOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen])

  return (
    <header className="pointer-events-none fixed inset-x-0 top-0 z-50 px-4 pt-4 sm:px-6 lg:px-8">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:pointer-events-auto focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-white focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:text-navy-900 focus:shadow-lg"
      >
        Skip to content
      </a>

      <div
        className={`pointer-events-auto mx-auto flex max-w-6xl items-center justify-between rounded-full border px-4 py-2.5 backdrop-blur-md transition-all duration-200 sm:px-6 ${
          isScrolled
            ? 'border-indigo-400/35 bg-navy-900/95 shadow-2xl shadow-navy-950/90'
            : 'border-indigo-400/25 bg-navy-900/80 shadow-xl shadow-navy-950/70'
        }`}
      >
        <a
          href="#home"
          onClick={closeMenu}
          className="rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-electric-400"
        >
          <Logo variant="light" />
        </a>

        <nav aria-label="Primary" className="hidden items-center gap-1.5 md:flex">
          {NAV_ITEMS.map((item) => {
            const id = item.href.replace('#', '')
            const isActive = activeSection === id
            return (
              <a
                key={item.href}
                href={item.href}
                aria-current={isActive ? 'location' : undefined}
                className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-white/10 text-white'
                    : 'text-slate-300 hover:bg-white/5 hover:text-electric-400'
                }`}
              >
                {item.label}
              </a>
            )
          })}
        </nav>

        <div className="hidden items-center gap-2.5 md:flex">
          <a
            href={BRANDING.dashboard.signInHref}
            className="rounded-full px-4 py-2 text-sm font-semibold text-slate-200 transition-colors hover:bg-white/10 hover:text-white"
          >
            Sign In
          </a>
          <a
            href={BRANDING.dashboard.getStartedHref}
            className="rounded-full bg-white px-5 py-2 text-sm font-semibold text-navy-900 shadow-sm transition-all hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400"
          >
            Get Started
          </a>
        </div>

        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-expanded={mobileOpen}
          aria-controls="mobile-nav-drawer"
          aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
          className="inline-flex items-center justify-center rounded-full p-2 text-slate-200 transition-colors hover:bg-white/10 md:hidden"
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {mobileOpen && (
        <div
          id="mobile-nav-drawer"
          className="pointer-events-auto mx-auto mt-2 max-w-6xl animate-fade-up rounded-2xl border border-indigo-400/25 bg-navy-900/95 px-4 pb-5 pt-3 shadow-2xl backdrop-blur-md md:hidden"
        >
          <nav aria-label="Mobile" className="flex flex-col gap-1">
            {NAV_ITEMS.map((item) => {
              const id = item.href.replace('#', '')
              const isActive = activeSection === id
              return (
                <a
                  key={item.href}
                  href={item.href}
                  onClick={closeMenu}
                  className={`rounded-xl px-3 py-2.5 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-white/10 text-white'
                      : 'text-slate-200 hover:bg-white/5 hover:text-electric-400'
                  }`}
                >
                  {item.label}
                </a>
              )
            })}
          </nav>
          <div className="mt-4 flex flex-col gap-2.5 border-t border-slate-700/70 pt-4">
            <a
              href={BRANDING.dashboard.signInHref}
              onClick={closeMenu}
              className="rounded-full border border-slate-700 px-4 py-2.5 text-center text-sm font-semibold text-slate-200 hover:bg-white/5"
            >
              Sign In
            </a>
            <a
              href={BRANDING.dashboard.getStartedHref}
              onClick={closeMenu}
              className="rounded-full bg-white px-4 py-2.5 text-center text-sm font-semibold text-navy-900 hover:bg-sky-100"
            >
              Get Started
            </a>
          </div>
        </div>
      )}
    </header>
  )
}
