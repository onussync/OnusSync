# Push notifications (Android)

The SDK registers this device's FCM token with OnusSync, so a team member's reply to a handoff reaches the customer even when the app is closed. Notifications are generic and carry only a conversation ID; the app opens the conversation and the SDK fetches the real messages over the authenticated API.

Setup (Firebase project, `google-services.json`, SHA certificates, server credentials, Android 13 permission, Expo/CLI build steps, deployment checklist) is in [docs/MOBILE_PUSH_NOTIFICATIONS.md](../../../docs/MOBILE_PUSH_NOTIFICATIONS.md). Push needs a development build or bare app: **Expo Go is not supported**.

```bash
npm install @onus-sync/react-native @react-native-firebase/app @react-native-firebase/messaging
```

Both Firebase packages are optional peer dependencies, loaded only when push is enabled. Without them `push.enable()` rejects with `PUSH_UNAVAILABLE`.

## Quick start

```tsx
const config = {
  publicAppId: '…',
  baseUrl: 'https://api.example.com',
  deepLinkScheme: 'myshop',            // optional: notifications also carry myshop://conversations/<id>
};

function Root() {
  const [openId, setOpenId] = useState<string | null>(null);
  const push = useOnusPush({
    onOpen: (n) => setOpenId(n.conversationId),   // user tapped a notification (background or cold start)
    onReceive: (n) => showBanner(n),              // arrived while the app is in the foreground
    appState: AppState,                           // re-syncs the token when the app returns to the foreground
  });

  return <Button title="Notify me" onPress={async () => {
    const result = await push.enable();           // permission prompt + FCM token registration
    if (result.status === 'permission_denied') showHint();
  }} />;
}

// Open the conversation: the SDK fetches it with the device session; a conversation this customer
// does not own returns NOT_FOUND no matter what the notification claimed.
const chat = useOnusChat({ conversationId: openId ?? undefined });
```

## API

`client.push` (or `useOnusPush()`):

| Member | Description |
| --- | --- |
| `getPermission()` / `requestPermission()` | `'granted' \| 'denied' \| 'undetermined'`. On Android 13+ not-granted is reported as `undetermined` until a prompt returns `denied`. |
| `enable({ requestPermission?, preferences?, appVersionName? })` | Permission → FCM token → `PUT /mobile/push/token`. Returns `{ status: 'enabled', preferences }` or `{ status: 'permission_denied', permission }` (not an error; nothing is sent to the server). |
| `disable()` | Removes the server registration and the local FCM token; the chat session stays signed in. |
| `setPreferences({ handoffReplies?, handoffStatus?, conversationUpdates? })` | Per-device toggles, enforced by the server at enqueue and send time. |
| `getRegistration()` | Server-side status (never the token). |
| `sync()` | Re-checks permission and re-registers the token. Called on session start and by `useOnusPush` on foreground. |
| `listen()` | Start delivering `received`/`opened` events (including the cold-start tap) without registering. `enable()` and `useOnusPush` call it. |
| `subscribe('received' \| 'opened', listener)` | Event subscription; also available as `onNotificationReceived` / `onNotificationOpened` config callbacks. |
| `isEnabled` | True after `enable()` until `disable()`, logout, reset, or revocation. |

Helpers: `parseConversationDeepLink(url, scheme?)`, `buildConversationDeepLink(scheme, id)`, `parseNotificationData(message, { deepLinkScheme, foreground })`, `NOTIFICATION_CHANNEL_ID`.

An `OnusNotification` is `{ type, conversationId, deepLink, foreground }`. It never contains message text.

### Behavior you can rely on

- **Token refresh**: FCM token rotations are synchronized automatically, serialized, with the retry policy of other writes. If the device is offline the token is kept in memory and registered on the next `sync()`.
- **Logout, `logoutAll()`, `resetDevice()`, `revokeSession()` of the current session, and a revoked device** turn push off locally and delete the local FCM token, so the next person using the phone gets a different token. The server has already removed the registration. After logout call `enable()` again for the next customer.
- **Session expiry**: registration uses the normal session machinery (silent refresh, or device re-authentication). A session that restarts re-registers a token the server removed.
- **Permission revoked in system settings**: the next `sync()` disables push and tells the server.
- **Untrusted payloads**: only messages with `data.onussync === '1'`, a known `type`, and a UUID `conversationId` produce events; everything else (other libraries' pushes, forged payloads) is ignored.
- **Storage**: the FCM token is never written to AsyncStorage, secure storage, logs, callbacks, or state. Firebase owns its persistent copy.

### Channel and appearance

Notifications use Android channel `onussync_conversations`. Without a channel by that ID FCM uses its default channel. To control importance/sound, create the channel in your app (for example with Notifee) or pass `createFirebaseMessaging({ ensureChannel })` as `config.pushMessaging`.

### Using a different messaging library

Implement the `PushMessaging` interface (permission, token, refresh, foreground, opened, initial notification) and pass it as `config.pushMessaging`. This is also how the SDK's own tests run without Firebase.

## Testing your integration

- Local, no Firebase: use `config.pushMessaging` with a fake (see `tests/helpers/fake-push.mjs`).
- Real device: follow the checklist in [docs/MOBILE_PUSH_NOTIFICATIONS.md](../../../docs/MOBILE_PUSH_NOTIFICATIONS.md). You can simulate a tap with `adb shell am start -a android.intent.action.VIEW -d "myshop://conversations/<id>" com.yourcompany.shop`.
