import { useLayoutEffect } from 'react'

/**
 * Fades in every `[data-reveal]` element the first time it scrolls into view.
 *
 * Progressive enhancement: the hiding CSS only applies once `.reveal-ready` is on <html>,
 * which happens here. Without JavaScript, IntersectionObserver, or with reduced motion,
 * the page simply renders fully visible.
 *
 * Uses a `data-revealed` attribute (not a class) so React re-renders, which own
 * `className`, never undo the reveal. Runs as a layout effect so elements are hidden
 * before the first paint instead of flashing visible for one frame.
 */
export function useScrollReveal(): void {
  useLayoutEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reducedMotion || !('IntersectionObserver' in window)) return

    const root = document.documentElement
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          entry.target.setAttribute('data-revealed', '')
          observer.unobserve(entry.target)
        }
      },
      // Reveal slightly before the element's top edge passes the bottom 10% of the viewport.
      { rootMargin: '0px 0px -10% 0px' },
    )

    root.classList.add('reveal-ready')
    document
      .querySelectorAll('[data-reveal]:not([data-revealed])')
      .forEach((element) => observer.observe(element))

    return () => {
      observer.disconnect()
      root.classList.remove('reveal-ready')
    }
  }, [])
}
