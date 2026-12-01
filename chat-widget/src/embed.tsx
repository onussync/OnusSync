import { createRoot } from 'react-dom/client';
import { createWidgetApi } from './api/client.ts';
import { parseAppearance } from './appearance.ts';
import { ChatController } from './chat/controller.ts';
import { browserSessionStore, createSessionStorage } from './chat/storage.ts';
import { parseWidgetConfig } from './config.ts';
import widgetCss from './ui/widget.css?inline';
import { Widget } from './ui/Widget.tsx';

export interface MountOptions {
  installationId: string;
  apiBaseUrl: string;
  /** Element to attach the widget to; defaults to document.body. */
  container?: HTMLElement;
  /** Optional brand colour (`#rrggbb` or `#rgb`); invalid values fall back to the template colour. */
  accentColor?: string;
  /** Optional suggested questions (up to 4, each up to 60 characters). */
  quickReplies?: string[];
}

export interface MountedWidget {
  unmount(): void;
}

const HOST_TAG = 'onussync-chat-widget';

/**
 * Mount the widget into an open shadow root on a dedicated host element. Styles live only in
 * that shadow root, so host CSS does not restyle the widget and widget CSS does not touch the
 * host page.
 */
export function mount(options: MountOptions): MountedWidget {
  const config = parseWidgetConfig(options);
  const appearance = parseAppearance(options);
  const host = document.createElement(HOST_TAG);
  (options.container ?? document.body).appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = widgetCss;
  const container = document.createElement('div');
  container.className = 'osw-root';
  shadow.append(style, container);

  const controller = new ChatController({
    installationId: config.installationId,
    api: createWidgetApi({ apiBaseUrl: config.apiBaseUrl }),
    storage: createSessionStorage(config.installationId, browserSessionStore()),
  });
  controller.resumeIfStored();

  const root = createRoot(container);
  root.render(<Widget controller={controller} appearance={appearance} />);

  return {
    unmount() {
      root.unmount();
      controller.dispose();
      host.remove();
    },
  };
}

// Auto-mount for `<script src=".../onussync-widget.js" data-installation-id="..." data-api-base-url="...">`,
// with optional `data-accent-color="#7c3aed"` and `data-quick-replies="Track my order|Return policy"`.
// A configuration problem is reported on the script element (data-onussync-error), not logged.
const script = typeof document !== 'undefined' ? document.currentScript : null;

if (script instanceof HTMLScriptElement && script.dataset.installationId !== undefined) {
  const start = () => {
    try {
      mount({
        installationId: script.dataset.installationId ?? '',
        apiBaseUrl: script.dataset.apiBaseUrl ?? '',
        accentColor: script.dataset.accentColor,
        quickReplies: script.dataset.quickReplies?.split('|'),
      });
    } catch (error) {
      script.dataset.onussyncError = error instanceof Error ? error.message : 'Widget failed to start.';
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
