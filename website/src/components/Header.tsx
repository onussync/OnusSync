import { Menu, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { BRANDING } from '../config/branding'
import { NAV_ITEMS } from '../data/landing'
import { Logo } from './Logo'
import { ThemeToggle } from './ThemeToggle'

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
        className="sr-only focus:not-sr-only focus:pointer-events-auto focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-ink focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:text-canvas focus:shadow-lg"
      >
        Skip to content
      </a>

      <div
        className={`pointer-events-auto mx-auto flex max-w-6xl items-center justify-between rounded-xl border border-line px-4 py-2.5 backdrop-blur-md transition-colors duration-200 sm:px-5 ${
          isScrolled ? 'bg-canvas/95 shadow-sm' : 'bg-canvas/75'
        }`}
      >
        <a
          href="#home"
          onClick={closeMenu}
          className="rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Logo variant="auto" />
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
                className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-ink/10 text-ink'
                    : 'text-ink-muted hover:bg-ink/5 hover:text-ink'
                }`}
              >
                {item.label}
              </a>
            )
          })}
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          <ThemeToggle />
          <a
            href={BRANDING.dashboard.signInHref}
            className="rounded-lg px-4 py-2 text-sm font-semibold text-ink-muted transition-colors hover:bg-ink/5 hover:text-ink"
          >
            Sign In
          </a>
          <a
            href={BRANDING.dashboard.getStartedHref}
            className="rounded-lg bg-ink px-5 py-2 text-sm font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Get Started
          </a>
        </div>

        <div className="flex items-center gap-1 md:hidden">
        <ThemeToggle />
        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-expanded={mobileOpen}
          aria-controls="mobile-nav-drawer"
          aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-ink transition-colors hover:bg-ink/10"
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
        </div>
      </div>

      {mobileOpen && (
        <div
          id="mobile-nav-drawer"
          className="pointer-events-auto mx-auto mt-2 max-w-6xl animate-fade-up rounded-xl border border-line bg-canvas/95 px-4 pb-5 pt-3 shadow-lg backdrop-blur-md md:hidden"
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
                  className={`rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-ink/10 text-ink'
                      : 'text-ink-muted hover:bg-ink/5 hover:text-ink'
                  }`}
                >
                  {item.label}
                </a>
              )
            })}
          </nav>
          <div className="mt-4 flex flex-col gap-2.5 border-t border-line pt-4">
            <a
              href={BRANDING.dashboard.signInHref}
              onClick={closeMenu}
              className="rounded-lg border border-line px-4 py-2.5 text-center text-sm font-semibold text-ink hover:bg-ink/5"
            >
              Sign In
            </a>
            <a
              href={BRANDING.dashboard.getStartedHref}
              onClick={closeMenu}
              className="rounded-lg bg-ink px-4 py-2.5 text-center text-sm font-semibold text-canvas hover:opacity-85"
            >
              Get Started
            </a>
          </div>
        </div>
      )}
    </header>
  )
}
