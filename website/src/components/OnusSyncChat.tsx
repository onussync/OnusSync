import { useEffect } from 'react'
import { readOnusSyncWidgetConfig } from '../config/onussync'

const SCRIPT_ID = 'onussync-chat-widget-script'

/**
 * Embeds the existing OnusSync chat widget (chat-widget/) exactly as a customer website would:
 * one script tag with data attributes. The widget renders in its own Shadow DOM, so the site's
 * Tailwind styles and the widget's styles do not affect each other. Renders nothing itself.
 */
export function OnusSyncChat() {
  useEffect(() => {
    const config = readOnusSyncWidgetConfig()
    // Guard against double insertion (React StrictMode runs effects twice in development).
    if (!config || document.getElementById(SCRIPT_ID)) return

    const script = document.createElement('script')
    script.id = SCRIPT_ID
    script.src = config.scriptUrl
    script.async = true
    script.dataset.installationId = config.installationId
    script.dataset.apiBaseUrl = config.apiUrl
    document.body.appendChild(script)
  }, [])

  return null
}
