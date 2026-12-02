/**
 * Live-demo chat widget configuration (Step 12.03 + Step 1.2 audit remediation).
 *
 * - VITE_ONUSSYNC_INSTALLATION_ID: public installation ID from the dashboard (not a secret)
 * - VITE_ONUSSYNC_API_URL: OnusSync API origin, e.g. http://127.0.0.1:3000
 * - VITE_ONUSSYNC_WIDGET_URL: widget script URL (default: /onussync-widget.js, copied by
 *   `npm run widget:sync` from chat-widget/dist)
 *
 * When explicit build-time variables are present (including empty strings to disable the
 * widget in tests), they are strictly validated and never overridden. Only when no build-time
 * widget variables are provided and the page is served from the production TuneOnus origin
 * (`https://ai.tuneonus.com`), the public hosted installation defaults are used so production
 * continues working without requiring hardcoded script tags in index.html.
 */
export interface OnusSyncWidgetConfig {
  installationId: string
  apiUrl: string
  scriptUrl: string
}

export interface WidgetEnvInput {
  VITE_ONUSSYNC_INSTALLATION_ID?: string
  VITE_ONUSSYNC_API_URL?: string
  VITE_ONUSSYNC_WIDGET_URL?: string
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const PUBLIC_TUNEONUS_ORIGIN = 'https://ai.tuneonus.com'
export const PUBLIC_TUNEONUS_CONFIG: Readonly<OnusSyncWidgetConfig> = {
  installationId: 'f789be0a-0f7f-4e76-9cb2-01a961dcde46',
  apiUrl: 'https://onussync-backend.onrender.com',
  scriptUrl: 'https://ai.tuneonus.com/onussync-widget.js',
}

function httpUrl(value: string | undefined, baseOrigin: string): string | null {
  if (!value?.trim()) return null
  try {
    const url = baseOrigin ? new URL(value.trim(), baseOrigin) : new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href.replace(/\/+$/, '') : null
  } catch {
    return null
  }
}

export function resolveOnusSyncWidgetConfig(
  env: WidgetEnvInput,
  origin: string,
): OnusSyncWidgetConfig | null {
  const hasExplicitEnv =
    env.VITE_ONUSSYNC_INSTALLATION_ID !== undefined || env.VITE_ONUSSYNC_API_URL !== undefined

  if (!hasExplicitEnv) {
    return origin === PUBLIC_TUNEONUS_ORIGIN ? { ...PUBLIC_TUNEONUS_CONFIG } : null
  }

  const installationId = env.VITE_ONUSSYNC_INSTALLATION_ID?.trim().toLowerCase() ?? ''
  const apiUrl = httpUrl(env.VITE_ONUSSYNC_API_URL, origin)
  const scriptUrl = httpUrl(env.VITE_ONUSSYNC_WIDGET_URL || '/onussync-widget.js', origin)

  if (!UUID_PATTERN.test(installationId) || !apiUrl || !scriptUrl) return null
  return { installationId, apiUrl, scriptUrl }
}

export function readOnusSyncWidgetConfig(): OnusSyncWidgetConfig | null {
  const env: WidgetEnvInput =
    typeof import.meta.env === 'object' && import.meta.env !== null
      ? {
          VITE_ONUSSYNC_INSTALLATION_ID: import.meta.env.VITE_ONUSSYNC_INSTALLATION_ID,
          VITE_ONUSSYNC_API_URL: import.meta.env.VITE_ONUSSYNC_API_URL,
          VITE_ONUSSYNC_WIDGET_URL: import.meta.env.VITE_ONUSSYNC_WIDGET_URL,
        }
      : {}

  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  return resolveOnusSyncWidgetConfig(env, origin)
}
