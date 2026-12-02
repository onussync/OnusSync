import { useEffect, useState } from 'react';
import {
  ActivityIndicator, AppState, FlatList, KeyboardAvoidingView, Linking, Pressable, SafeAreaView,
  StyleSheet, Switch, Text, TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import {
  OnusSyncProvider, parseConversationDeepLink, useOnusChat, useOnusPush, useOnusSync,
  type IdentityAssertionProvider, type OnusNotification, type OnusSyncConfig, type PushPreferences,
} from '@onus-sync/react-native';
import {
  createOnusTheme, OnusChatView, OnusConversationHistoryView,
  type MessageBubbleProps,
} from '@onus-sync/react-native/ui';

// Must match "scheme" in app.json. Notifications and links then look like
// onussync-example://conversations/<conversation id>.
const DEEP_LINK_SCHEME = 'onussync-example';

// Public values only. Nothing here is a secret: the SDK authenticates with a device key that never
// leaves the Android Keystore. Set these in .env (EXPO_PUBLIC_* variables are bundled into the app).
const config: OnusSyncConfig = {
  publicAppId: process.env.EXPO_PUBLIC_ONUSSYNC_PUBLIC_APP_ID ?? 'replace-with-your-public-app-id',
  baseUrl: process.env.EXPO_PUBLIC_ONUSSYNC_BASE_URL ?? 'https://api.example.com',
  ...(process.env.EXPO_PUBLIC_PLAY_INTEGRITY_PROJECT_NUMBER
    ? { playIntegrityCloudProjectNumber: process.env.EXPO_PUBLIC_PLAY_INTEGRITY_PROJECT_NUMBER }
    : {}),
  deepLinkScheme: DEEP_LINK_SCHEME,
  callbacks: { onError: (error) => console.warn(`[onussync] ${error.code}`) },
};

// YOUR backend authenticates the customer and returns a signed identity assertion for the nonce.
// See docs/identity.md. The SDK never sees the customer's credentials.
const IDENTITY_ENDPOINT = process.env.EXPO_PUBLIC_IDENTITY_ENDPOINT ?? 'https://your-backend.example.com/onussync/identity';

export default function App() {
  return (
    <OnusSyncProvider config={config}>
      <Root />
    </OnusSyncProvider>
  );
}

function Root() {
  const { state, error, initialize } = useOnusSync();
  const [tab, setTab] = useState<'prebuilt' | 'custom' | 'headless' | 'history' | 'notifications' | 'account'>('prebuilt');
  // The conversation a notification (or deep link) asked to open. It is only an ID: the Chat
  // screen fetches the conversation and its messages through the SDK's authenticated API, which
  // answers 404 for a conversation this customer does not own.
  const [openConversationId, setOpenConversationId] = useState<string | null>(null);
  const [banner, setBanner] = useState<OnusNotification | null>(null);

  const openConversation = (conversationId: string) => {
    setBanner(null);
    setOpenConversationId(conversationId);
    setTab('prebuilt');
  };

  const push = useOnusPush({
    // The user tapped a notification (app in background, or the tap that launched the app).
    onOpen: (notification) => openConversation(notification.conversationId),
    // The app is in the foreground: the OS shows nothing, so show our own banner.
    onReceive: (notification) => setBanner(notification),
    appState: AppState,
  });

  // Deep links from outside the notification flow, for example `adb shell am start -d <url>`.
  useEffect(() => {
    const handle = (url: string | null | undefined) => {
      const id = parseConversationDeepLink(url, DEEP_LINK_SCHEME);
      if (id) openConversation(id);
    };
    void Linking.getInitialURL().then(handle);
    const subscription = Linking.addEventListener('url', ({ url }) => handle(url));
    return () => subscription.remove();
  }, []);

  if (state.status === 'uninitialized' || state.status === 'initializing') {
    return <Centered><ActivityIndicator /><Text>Connecting…</Text></Centered>;
  }

  if (state.status !== 'ready') {
    return (
      <Centered>
        <Text style={styles.title}>{state.status === 'revoked' ? 'This device was signed out' : 'Chat is unavailable'}</Text>
        <Text>{error?.message}</Text>
        <Button label={state.status === 'revoked' ? 'Register this device again' : 'Try again'} onPress={() => void initialize()} />
      </Centered>
    );
  }

  return (
    <SafeAreaView style={styles.fill}>
      <StatusBar style="auto" />
      <View style={styles.tabs}>
        <Button label="Prebuilt" onPress={() => setTab('prebuilt')} />
        <Button label="Custom UI" onPress={() => setTab('custom')} />
        <Button label="Headless" onPress={() => setTab('headless')} />
        <Button label="History" onPress={() => setTab('history')} />
        <Button label="Push" onPress={() => setTab('notifications')} />
        <Button label="Account" onPress={() => setTab('account')} />
      </View>
      {banner ? (
        <Pressable style={styles.banner} onPress={() => openConversation(banner.conversationId)}>
          <Text style={styles.buttonText}>You have a new reply. Tap to read it.</Text>
        </Pressable>
      ) : null}
      {tab === 'prebuilt' ? (
        <OnusChatView
          key={`prebuilt-${openConversationId ?? 'latest'}`}
          {...(openConversationId ? { conversationId: openConversationId } : {})}
          onPressHistory={() => setTab('history')}
        />
      ) : null}
      {tab === 'custom' ? <CustomUiChat conversationId={openConversationId} onPressHistory={() => setTab('history')} /> : null}
      {tab === 'headless' ? <Chat key={`headless-${openConversationId ?? 'latest'}`} conversationId={openConversationId} /> : null}
      {tab === 'history' ? (
        <OnusConversationHistoryView
          selectedConversationId={openConversationId}
          onSelectConversation={(c) => openConversation(c.id)}
        />
      ) : null}
      {tab === 'notifications' ? <Notifications push={push} /> : null}
      {tab === 'account' ? <Account /> : null}
    </SafeAreaView>
  );
}

const customTheme = createOnusTheme('dark', {
  colors: { primary: '#0F766E', userBubble: '#0F766E' },
  radii: { md: 16 },
});

function CustomBubble({ message, onRetry }: MessageBubbleProps) {
  return (
    <View style={[styles.bubble, message.role === 'user' ? styles.mine : styles.theirs]}>
      <Text>{message.content}</Text>
      {message.status === 'failed' ? <Text style={styles.error} onPress={() => onRetry(message.localId)}>Retry</Text> : null}
    </View>
  );
}

function CustomUiChat({ conversationId, onPressHistory }: { conversationId: string | null; onPressHistory: () => void }) {
  return (
    <OnusChatView
      key={`custom-${conversationId ?? 'latest'}`}
      {...(conversationId ? { conversationId } : {})}
      theme={customTheme}
      locale="ta"
      title="OnusSync உதவி"
      onPressHistory={onPressHistory}
      components={{ MessageBubble: CustomBubble }}
    />
  );
}

function Chat({ conversationId }: { conversationId: string | null }) {
  // With an ID, the SDK loads exactly that conversation (and refuses one this customer does not own).
  const chat = useOnusChat(conversationId ? { conversationId } : {});
  const [text, setText] = useState('');

  const submit = () => {
    const value = text;
    setText('');
    void chat.send(value);
  };

  return (
    <KeyboardAvoidingView style={styles.fill} behavior="padding">
      {chat.isLoadingHistory ? <ActivityIndicator /> : null}
      <FlatList
        data={chat.messages}
        keyExtractor={(m) => m.localId}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => (
          <View style={[styles.bubble, item.role === 'user' ? styles.mine : styles.theirs]}>
            <Text>{item.content}</Text>
            {item.status === 'sending' ? <Text style={styles.meta}>Sending…</Text> : null}
            {item.status === 'failed' ? <Text style={styles.error} onPress={() => void chat.retry(item.localId)}>Failed. Tap to retry.</Text> : null}
          </View>
        )}
        ListFooterComponent={chat.isAssistantTyping ? <Text style={styles.meta}>Assistant is typing…</Text> : undefined}
        ListHeaderComponent={chat.hasMoreHistory ? <Button label="Load more" onPress={() => void chat.loadMoreHistory()} /> : undefined}
      />
      {chat.error ? <Text style={styles.error} onPress={chat.clearError}>{chat.error.message}</Text> : null}
      <View style={styles.row}>
        {chat.mode === 'human'
          ? <Button label="Back to AI" onPress={() => void chat.returnToAi()} />
          : <Button label="Talk to a person" onPress={() => void chat.requestHuman()} />}
        <Button label="New chat" onPress={chat.startNewConversation} />
      </View>
      <View style={styles.row}>
        <TextInput style={[styles.input, styles.fill]} value={text} onChangeText={setText} placeholder="Ask a question" editable={chat.mode !== 'closed'} />
        <Button label="Send" onPress={submit} disabled={chat.isSending || text.trim().length === 0} />
      </View>
    </KeyboardAvoidingView>
  );
}

function Notifications({ push }: { push: ReturnType<typeof useOnusPush> }) {
  const [message, setMessage] = useState<string | null>(null);
  const [preferences, setPreferences] = useState<PushPreferences>({ handoffReplies: true, handoffStatus: true, conversationUpdates: true });

  const enable = async () => {
    try {
      // Shows the Android 13+ permission prompt, then registers this device's FCM token.
      const result = await push.enable({ preferences });
      setMessage(
        result.status === 'enabled'
          ? 'Notifications are on. Ask for a person in Chat; their reply will arrive as a notification.'
          : 'Notifications are blocked. You can enable them in Android Settings > Apps > this app > Notifications.',
      );
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'Could not enable notifications.');
    }
  };

  const disable = async () => {
    try {
      await push.disable();
      setMessage('Notifications are off for this device.');
    } catch {
      setMessage('Could not turn notifications off. Check your connection and try again.');
    }
  };

  const toggle = async (key: keyof PushPreferences, value: boolean) => {
    const next = { ...preferences, [key]: value };
    setPreferences(next);
    if (!push.enabled) return;
    try {
      await push.setPreferences({ [key]: value });
    } catch {
      setPreferences(preferences);
      setMessage('Could not save that preference.');
    }
  };

  return (
    <View style={styles.list}>
      <Text style={styles.title}>Notifications: {push.enabled ? 'on' : 'off'}</Text>
      <Text style={styles.meta}>System permission: {push.permission}</Text>
      {push.enabled ? <Button label="Turn off" onPress={() => void disable()} /> : <Button label="Turn on" onPress={() => void enable()} />}
      {(['handoffReplies', 'handoffStatus', 'conversationUpdates'] as const).map((key) => (
        <View key={key} style={styles.row}>
          <Text style={styles.fill}>
            {key === 'handoffReplies' ? 'Replies from our team' : key === 'handoffStatus' ? 'Handoff updates' : 'Conversation updates'}
          </Text>
          <Switch value={preferences[key]} onValueChange={(value) => void toggle(key, value)} />
        </View>
      ))}
      <Text style={styles.meta}>
        Notifications never contain message text. Opening one loads the conversation securely inside the app.
      </Text>
      {message ? <Text>{message}</Text> : null}
    </View>
  );
}

function Account() {
  const { isIdentified, linkCustomer, logout, error } = useOnusSync();
  const [customer, setCustomer] = useState('');
  const [passcode, setPasscode] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  // Ask the app's own backend to authenticate the customer and sign an assertion for this nonce.
  const provider: IdentityAssertionProvider = async ({ nonce }) => {
    const response = await fetch(IDENTITY_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customer, passcode, nonce }),
    });
    if (!response.ok) throw new Error('Login failed');
    const body = (await response.json()) as { assertion: string };
    return body.assertion;
  };

  const login = async () => {
    try {
      await linkCustomer(provider);
      setPasscode('');
      setMessage('Signed in. Your chat history now follows your account.');
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'Sign-in failed');
    }
  };

  const signOut = async () => {
    try {
      await logout();
      setMessage('Signed out.');
    } catch {
      setMessage('Could not sign out. Check your connection and try again.');
    }
  };

  return (
    <View style={styles.list}>
      <Text style={styles.title}>{isIdentified ? 'Signed in' : 'Chatting anonymously'}</Text>
      {isIdentified ? (
        <Button label="Log out" onPress={() => void signOut()} />
      ) : (
        <>
          <TextInput style={styles.input} value={customer} onChangeText={setCustomer} placeholder="Customer ID" autoCapitalize="none" />
          <TextInput style={styles.input} value={passcode} onChangeText={setPasscode} placeholder="Passcode" secureTextEntry />
          <Button label="Sign in" onPress={() => void login()} disabled={!customer || !passcode} />
        </>
      )}
      {message ? <Text>{message}</Text> : null}
      {error ? <Text style={styles.error}>{error.message}</Text> : null}
    </View>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <View style={[styles.fill, styles.center]}>{children}</View>;
}

function Button({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.button, disabled && styles.disabled]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 8 },
  row: { flexDirection: 'row', gap: 8, padding: 8, alignItems: 'center' },
  list: { padding: 12, gap: 8 },
  title: { fontSize: 18, fontWeight: '600' },
  bubble: { padding: 10, borderRadius: 10, maxWidth: '85%' },
  mine: { alignSelf: 'flex-end', backgroundColor: '#d6e8ff' },
  theirs: { alignSelf: 'flex-start', backgroundColor: '#eee' },
  meta: { color: '#666', fontSize: 12 },
  error: { color: '#b00020', padding: 8 },
  input: { borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  button: { backgroundColor: '#1a56db', borderRadius: 8, paddingVertical: 10, paddingHorizontal: 14 },
  buttonText: { color: 'white', fontWeight: '600' },
  disabled: { opacity: 0.4 },
  banner: { backgroundColor: '#1a56db', padding: 12, marginHorizontal: 8, borderRadius: 8 },
});
