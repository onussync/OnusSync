import { useState, type CSSProperties } from 'react';
import {
  OnusSyncProvider,
  useOnusChat,
  useOnusSync,
  type OnusSyncConfig,
} from '@onus-sync/react';
import { OnusChat, type OnusLocale, type OnusThemeMode } from '@onus-sync/react/ui';

const DEFAULT_APP_ID = 'wa_demo_clinic_app_id';
const DEFAULT_BASE_URL = 'http://localhost:4000';

const pageStyle: CSSProperties = {
  fontFamily: 'Arial, sans-serif',
  margin: 0,
  minHeight: '100vh',
  background: '#f4f6fa',
  color: '#222',
};

const headerStyle: CSSProperties = {
  background: '#111827',
  color: 'white',
  padding: '25px 40px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
};

const mainStyle: CSSProperties = {
  maxWidth: 960,
  margin: '40px auto',
  padding: 30,
  background: 'white',
  borderRadius: 12,
  boxShadow: '0 4px 18px rgba(17, 24, 39, 0.06)',
};

const badgeStyle: CSSProperties = {
  display: 'inline-block',
  background: '#dcfce7',
  color: '#166534',
  padding: '8px 14px',
  borderRadius: 20,
  fontSize: 13,
  fontWeight: 600,
};

function DemoWorkspace({
  theme,
  locale,
  primaryColor,
  variant,
  onThemeChange,
  onLocaleChange,
  onPrimaryColorChange,
  onVariantChange,
}: {
  theme: OnusThemeMode;
  locale: OnusLocale;
  primaryColor: string;
  variant: 'inline' | 'floating';
  onThemeChange: (mode: OnusThemeMode) => void;
  onLocaleChange: (loc: OnusLocale) => void;
  onPrimaryColorChange: (color: string) => void;
  onVariantChange: (v: 'inline' | 'floating') => void;
}) {
  const sync = useOnusSync();
  const chat = useOnusChat({ loadConversationList: true });

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)', gap: 24, marginTop: 24 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ padding: 16, border: '1px solid #e5e7eb', borderRadius: 8, background: '#f9fafb' }}>
          <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Session &amp; Headless State</h3>
          <div style={{ fontSize: 13, lineHeight: 1.7 }}>
            <div><strong>SDK Status:</strong> <code>{sync.state.status}</code></div>
            <div><strong>Session ID:</strong> <code>{sync.state.sessionId ?? 'none'}</code></div>
            <div><strong>Online:</strong> <code>{String(!sync.isOffline)}</code></div>
            <div><strong>Conversation:</strong> <code>{chat.conversation?.id ?? 'new'}</code></div>
            <div><strong>Chat Mode:</strong> <code>{chat.mode}</code></div>
            <div><strong>Saved Conversations:</strong> <code>{chat.conversations.length}</code></div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
            <button type="button" onClick={() => void sync.initialize()}>
              Initialize / Reconnect
            </button>
            <button type="button" onClick={() => void sync.logout()}>
              Logout
            </button>
            <button type="button" onClick={() => void chat.loadConversations()}>
              Refresh History
            </button>
            <button type="button" onClick={() => void chat.requestHuman('Demo handoff request')}>
              Request Human
            </button>
            <button type="button" onClick={() => void chat.returnToAi()}>
              Return to AI
            </button>
          </div>
        </div>

        <div style={{ padding: 16, border: '1px solid #e5e7eb', borderRadius: 8, background: '#f9fafb' }}>
          <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>UI Customization</h3>
          <div style={{ display: 'grid', gap: 10, fontSize: 13 }}>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Theme</span>
              <select value={theme} onChange={(e) => onThemeChange(e.target.value as OnusThemeMode)}>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Language</span>
              <select value={locale} onChange={(e) => onLocaleChange(e.target.value as OnusLocale)}>
                <option value="en">English (en)</option>
                <option value="ta">Tamil (ta)</option>
              </select>
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Brand Color</span>
              <input type="color" value={primaryColor} onChange={(e) => onPrimaryColorChange(e.target.value)} />
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Widget Variant</span>
              <select value={variant} onChange={(e) => onVariantChange(e.target.value as 'inline' | 'floating')}>
                <option value="inline">Inline</option>
                <option value="floating">Floating</option>
              </select>
            </label>
          </div>
        </div>
      </div>

      <div>
        <OnusChat
          variant={variant}
          defaultOpen
          theme={theme}
          locale={locale}
          primaryColor={primaryColor}
          title="Clinic Support"
          welcomeMessage="Ask about appointments, clinic hours, or connect with our care team."
          suggestedQuestions={[
            'What are your clinic hours?',
            'How do I book an appointment?',
          ]}
        />
      </div>
    </div>
  );
}

export function App() {
  const [publicAppId, setPublicAppId] = useState(DEFAULT_APP_ID);
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [activeConfig, setActiveConfig] = useState<OnusSyncConfig>({
    publicAppId: DEFAULT_APP_ID,
    baseUrl: DEFAULT_BASE_URL,
    allowInsecureHttp: true,
  });

  const [theme, setTheme] = useState<OnusThemeMode>('light');
  const [locale, setLocale] = useState<OnusLocale>('en');
  const [primaryColor, setPrimaryColor] = useState('#1A56DB');
  const [variant, setVariant] = useState<'inline' | 'floating'>('inline');

  return (
    <div style={pageStyle}>
      <header style={headerStyle}>
        <h2 style={{ margin: 0 }}>OnusSync Demo Website</h2>
        <span style={{ fontSize: 13, color: '#9ca3af' }}>@onus-sync/react</span>
      </header>

      <main style={mainStyle}>
        <span style={badgeStyle}>React SDK Integration</span>

        <h1 style={{ color: '#111827', marginTop: 14 }}>Welcome to Our Demo Website</h1>

        <p>
          This demo website uses the official <code>@onus-sync/react</code> SDK to demonstrate
          browser session initialization, conversation history, messaging, and human handoff.
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setActiveConfig({
              publicAppId: publicAppId.trim(),
              baseUrl: baseUrl.trim(),
              allowInsecureHttp: baseUrl.trim().startsWith('http://'),
            });
          }}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 12,
            alignItems: 'flex-end',
            padding: 14,
            borderRadius: 8,
            background: '#f3f4f6',
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, flex: '1 1 220px' }}>
            <span>Public App ID (<code>wa_...</code>)</span>
            <input
              type="text"
              value={publicAppId}
              onChange={(e) => setPublicAppId(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #d1d5db' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, flex: '1 1 220px' }}>
            <span>API Base URL</span>
            <input
              type="text"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #d1d5db' }}
            />
          </label>
          <button type="submit" style={{ padding: '8px 14px', borderRadius: 6, cursor: 'pointer' }}>
            Apply Config
          </button>
        </form>

        <OnusSyncProvider config={activeConfig}>
          <DemoWorkspace
            theme={theme}
            locale={locale}
            primaryColor={primaryColor}
            variant={variant}
            onThemeChange={setTheme}
            onLocaleChange={setLocale}
            onPrimaryColorChange={setPrimaryColor}
            onVariantChange={setVariant}
          />
        </OnusSyncProvider>
      </main>
    </div>
  );
}
