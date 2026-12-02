# OnusSync Clinic Demo (`@onus-sync/react`)

This demo website demonstrates the official `@onus-sync/react` SDK replacing the legacy Script Tag widget integration.

## What It Demonstrates

- `OnusSyncProvider` session initialization and cleanup
- `useOnusSync` and `useOnusChat` headless state & controls
- `<OnusChat />` prebuilt and customizable chat UI (inline & floating)
- Conversation history list and switching
- Message sending, idempotent retry, and pagination
- Human handoff (`Request Human`) and `Return to AI`
- Light/Dark theme, brand color customization, and English/Tamil (`en` / `ta`) localization

## Local Run Instructions

1. Build the `@onus-sync/react` package first:

   ```bash
   cd ../../packages/react
   npm install
   npm run build
   ```

2. Install dependencies and start the demo:

   ```bash
   cd ../../demo-website/clinic
   npm install
   npm run dev
   ```

3. Open `http://localhost:5500` in your browser.
4. Enter a valid `wa_...` Public App ID (whose allowed origins include `http://localhost:5500`) and your OnusSync backend URL (for example `http://localhost:4000`), then click **Apply Config**.
