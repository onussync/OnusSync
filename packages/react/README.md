# @onus-sync/react

Official React SDK for [OnusSync](https://onussync.com) web applications.

## Features

- `OnusSyncProvider` with automatic session initialization, token refresh rotation (`X-Refresh-Operation-Id`), and cleanup
- Headless hooks (`useOnusSync`, `useOnusChat`) with zero UI dependencies
- Prebuilt & customizable `<OnusChat />` (inline or floating launcher) and `<OnusConversationHistory />`
- Light & Dark themes, brand color & logo customization, and component overrides
- Built-in English (`en`) and Tamil (`ta`) localization
- Idempotent conversation creation and message sending/retries
- Human handoff & return-to-AI lifecycle
- Strict runtime validation of all `/api/v1/web` responses

## Quick Start

```tsx
import { OnusSyncProvider } from '@onus-sync/react';
import { OnusChat } from '@onus-sync/react/ui';

export function App() {
  return (
    <OnusSyncProvider
      config={{
        publicAppId: 'wa_your_public_app_id',
        baseUrl: 'https://api.example.com',
      }}
    >
      <OnusChat variant="floating" theme="light" locale="en" />
    </OnusSyncProvider>
  );
}
```

## Headless Usage

Import only from `@onus-sync/react` (without `@onus-sync/react/ui`) to build a completely custom UI:

```tsx
import { OnusSyncProvider, useOnusSync, useOnusChat } from '@onus-sync/react';
```
