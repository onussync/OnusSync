# Chat widget

Embeddable visitor chat for OnusSync installations (Step 12.02). One self-contained script,
`dist/onussync-widget.js`, built with React and rendered inside a Shadow DOM.

## Embed

```html
<script
  src="https://<your-cdn>/onussync-widget.js"
  data-installation-id="<installation UUID from the dashboard>"
  data-api-base-url="https://<api host>"
></script>
```

Optional look-and-feel attributes (the dashboard's embed section can add them):

| Attribute | Example | Effect |
| --- | --- | --- |
| `data-accent-color` | `"#7c3aed"` | Brand colour for the launcher, visitor bubbles, buttons and chips. Text colour is picked for contrast. Invalid values are ignored. |
| `data-quick-replies` | `"Track my order\|Return policy"` | Up to 4 tap-to-ask suggestions (60 characters each) shown before the visitor writes. Defaults to generic suggestions. |

Assistant and team replies support a small, safe Markdown subset (bold, italic, code, lists,
http(s)/mailto/tel links); it is rendered as React nodes, never as HTML.

or programmatically: `OnusSyncWidget.mount({ installationId, apiBaseUrl, container?, accentColor?, quickReplies? })`, which
returns `{ unmount() }`. The page's origin must be on the installation's allowlist. A
configuration error is written to the script tag's `data-onussync-error` attribute (nothing is
logged to the console).

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run build` | Type-check and build `dist/onussync-widget.js` (IIFE, ASCII-only) |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm test` | Unit tests (Node test runner; controller, API client, parsers, copy, storage) |
| `npm run test:browser` | Mocked-API Chromium tests against the built bundle (run `npm run build` first) |
| `node --test tests/browser/widget.live.mjs` | Live smoke test against `backend/dist` on an isolated schema (needs `TEST_DATABASE_URL`) |
| `npm run dev` | Development host page (`index.html?installationId=…&apiBaseUrl=…`) |

Browser tests use existing Playwright Core and Chromium (not dependencies): set
`PLAYWRIGHT_MODULE_PATH` and `CHROMIUM_EXECUTABLE_PATH`. `WIDGET_LIVE_DEBUG=1` prints live-test
progress (paths and status codes only).

## Layout

- `src/api/` — typed client for `/api/v1/widget` and response validation
- `src/chat/` — `ChatController` (framework-free chat logic), session storage, visitor-facing copy
- `src/ui/` — React components and shadow-scoped CSS
- `src/embed.tsx` — Shadow DOM mount and script-tag auto-mount
