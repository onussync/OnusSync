/**
 * Live-demo chat widget configuration (Step 12.03). The widget is added only when both the
 * installation ID and the API URL are configured, so deployments without a reachable OnusSync
 * backend keep the site unchanged.
 *
 * - VITE_ONUSSYNC_INSTALLATION_ID: public installation ID from the dashboard (not a secret)
 * - VITE_ONUSSYNC_API_URL: OnusSync API origin, e.g. http://127.0.0.1:3000
 * - VITE_ONUSSYNC_WIDGET_URL: widget script URL (default: /onussync-widget.js, copied by
 *   `npm run widget:sync` from chat-widget/dist)
 */
export interface OnusSyncWidgetConfig {
  installationId: string
  apiUrl: string
  scriptUrl: string
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function httpUrl(value: string | undefined): string | null {
  if (!value?.trim()) return null
  try {
    const url = new URL(value.trim(), window.location.origin)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href.replace(/\/+$/, '') : null
  } catch {
    return null
  }
}

export function readOnusSyncWidgetConfig(): OnusSyncWidgetConfig | null {
  const installationId = import.meta.env.VITE_ONUSSYNC_INSTALLATION_ID?.trim() ?? ''
  const apiUrl = httpUrl(import.meta.env.VITE_ONUSSYNC_API_URL)
  const scriptUrl = httpUrl(import.meta.env.VITE_ONUSSYNC_WIDGET_URL || '/onussync-widget.js')

  if (!UUID_PATTERN.test(installationId) || !apiUrl || !scriptUrl) return null
  return { installationId, apiUrl, scriptUrl }
}
