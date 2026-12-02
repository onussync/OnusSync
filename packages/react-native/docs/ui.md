# Prebuilt & Customizable Chat UI (`@onus-sync/react-native/ui`)

The OnusSync SDK supports three integration modes without breaking existing headless consumers:

1. **Prebuilt UI**: Drop-in `<OnusChatView />` and `<OnusConversationHistoryView />` from `@onus-sync/react-native/ui`.
2. **Customizable UI**: Customize themes (light/dark, colors, typography, radii, spacing, bubble styles), logo, English/Tamil strings, or replace individual subcomponents via `components` slots.
3. **Headless SDK**: Import only from `@onus-sync/react-native` (`OnusSyncProvider`, `useOnusChat`, `useOnusSync`, `OnusSyncClient`). No UI modules are loaded.

## Installation & Compatibility

No extra packages are required. The UI layer uses core `react-native` primitives (no WebView, no external UI libraries) and works with Expo development builds and React Native CLI.

```tsx
import { OnusSyncProvider } from '@onus-sync/react-native';
import { OnusChatView } from '@onus-sync/react-native/ui';

export function SupportScreen() {
  return (
    <OnusSyncProvider config={{ publicAppId: 'YOUR_PUBLIC_APP_ID', baseUrl: 'https://api.example.com' }}>
      <OnusChatView />
    </OnusSyncProvider>
  );
}
```

## Prebuilt Components

### `<OnusChatView />`

Built on top of `useOnusSync()` and `useOnusChat()` with zero duplicate networking or auth logic:

- Chat header with title, status subtitle, optional `logo`, optional history button (`onPressHistory`), and new-chat button.
- Message list with customer, AI assistant, operator, and system bubbles, citations, sending/failed indicators, tap-to-retry, and `loadMoreHistory`.
- Composer with send button, disabled automatically when `mode === 'closed'` or device is `revoked`/`error`.
- Typing indicator (`isAssistantTyping`), loading state, empty state, error banner, and connection/revocation banner.
- Human handoff controls (`Talk to a person` / `Back to AI`).

### `<OnusConversationHistoryView />`

Lists the customer's conversations using `client.conversations.list()` with cursor pagination:

```tsx
<OnusConversationHistoryView
  selectedConversationId={activeId}
  onSelectConversation={(c) => setActiveId(c.id)}
/>
```

## Theme Customization

Pass `'light'` (default), `'dark'`, a partial override object, or a full theme built with `createOnusTheme`:

```tsx
import { createOnusTheme, OnusChatView } from '@onus-sync/react-native/ui';

const brandTheme = createOnusTheme('dark', {
  colors: {
    primary: '#7C3AED',
    userBubble: '#7C3AED',
    assistantBubble: '#1E293B',
    operatorBubble: '#0F766E',
  },
  typography: {
    fontFamily: 'System',
    fontSizeMd: 16,
  },
  radii: { md: 16 },
  spacing: { md: 14 },
});

<OnusChatView theme={brandTheme} logo={require('./assets/logo.png')} />;
```

## Localization (English & Tamil) and String Overrides

```tsx
<OnusChatView
  locale="ta"
  strings={{ headerTitle: 'எங்கள் உதவி மையம்' }}
/>
```

Built-in locales: `'en'` (default) and `'ta'` (Tamil). Any key in `OnusStrings` can be overridden via `strings`.

## Component Override Slots

Replace any subcomponent via `components`:

```tsx
<OnusChatView
  components={{
    Header: MyCustomHeader,
    MessageBubble: MyCustomBubble,
    Composer: MyCustomComposer,
    TypingIndicator: MyTyping,
    ConnectionBanner: MyBanner,
    HandoffControls: MyHandoffBar,
    LoadingState: MyLoading,
    EmptyState: MyEmpty,
    ErrorState: MyError,
  }}
/>
```

## Human Handoff Behavior & Limitations

- **AI active (`active`)**: Shows **Talk to a person** (`requestHuman()`).
- **Pending human (`pending_human`)**: Shows the pending notice and **Back to AI** (`returnToAi()`).
- **Human active (`human_active`)**: Shows the operator-active notice. **Back to AI** is hidden once an operator has accepted the handoff, and if the server returns `HANDOFF_ALREADY_ACCEPTED`, the UI locks out return-to-AI and displays `handoffAcceptedNotice`.
- There is no accepted-handoff termination endpoint; the UI never fakes a successful handoff or return-to-AI transition.

## Migration & Backward Compatibility

- Existing headless imports from `@onus-sync/react-native` are unchanged.
- `package.json` `exports` exposes `.` (headless) and `./ui` (UI layer) separately so bundlers and TypeScript resolve each entry point cleanly without pulling UI code into headless apps.
