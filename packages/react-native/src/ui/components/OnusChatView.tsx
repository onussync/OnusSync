import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import { useOnusChat } from '../../react/useOnusChat';
import { useOnusSync } from '../../react/useOnusSync';
import { resolveStrings } from '../i18n/resolve';
import { createOnusTheme } from '../theme/defaults';
import { resolveTheme } from '../theme/resolve';
import type { OnusChatViewProps } from '../types';
import { DefaultChatHeader } from './ChatHeader';
import { DefaultComposer } from './Composer';
import { DefaultHandoffControls } from './HandoffControls';
import { DefaultMessageBubble } from './MessageBubble';
import { MessageList } from './MessageList';
import { DefaultConnectionBanner, DefaultEmptyState, DefaultErrorState, DefaultLoadingState } from './StateViews';
import { DefaultTypingIndicator } from './TypingIndicator';

export function OnusChatView({
  conversationId,
  resumeLatest,
  pageSize,
  maxInitialMessages,
  pollIntervalMs,
  theme: themeProp,
  locale,
  strings: stringOverrides,
  title,
  logo,
  showHandoffControls,
  showNewChatButton = true,
  useRemoteConfig = true,
  onPressHistory,
  consent,
  components = {},
  onConversationChange,
  onError,
  style,
  contentContainerStyle,
  headerStyle,
  headerTitleStyle,
}: OnusChatViewProps) {
  const sync = useOnusSync();
  const chat = useOnusChat({
    ...(conversationId !== undefined ? { conversationId } : {}),
    ...(resumeLatest !== undefined ? { resumeLatest } : {}),
    ...(pageSize !== undefined ? { pageSize } : {}),
    ...(maxInitialMessages !== undefined ? { maxInitialMessages } : {}),
    ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}),
  });

  const [draft, setDraft] = useState('');
  const [acceptedBlockedId, setAcceptedBlockedId] = useState<string | null>(null);

  const remote = useRemoteConfig ? sync.uiConfig : null;
  const effectiveLocale = locale ?? remote?.language ?? 'en';
  const effectiveShowHandoff = showHandoffControls ?? remote?.showHandoff ?? true;

  const baseTheme = useMemo(() => {
    if (themeProp !== undefined) return resolveTheme(themeProp);
    if (!remote) return resolveTheme('light');
    return createOnusTheme(remote.theme, {
      colors: {
        primary: remote.primaryColor,
        userBubble: remote.primaryColor,
        secondary: remote.secondaryColor,
      },
      radii: {
        md: remote.composer.borderRadius,
      },
    });
  }, [themeProp, remote]);

  const theme = useMemo(() => {
    if (!headerStyle && !headerTitleStyle) return baseTheme;
    return {
      ...baseTheme,
      styles: {
        ...baseTheme.styles,
        ...(headerStyle ? { header: [baseTheme.styles?.header, headerStyle] as never } : {}),
        ...(headerTitleStyle ? { headerTitle: [baseTheme.styles?.headerTitle, headerTitleStyle] as never } : {}),
      },
    };
  }, [baseTheme, headerStyle, headerTitleStyle]);

  const strings = useMemo(() => resolveStrings(effectiveLocale, stringOverrides), [effectiveLocale, stringOverrides]);
  const effectiveTitle = title ?? stringOverrides?.headerTitle ?? remote?.headerTitle ?? strings.headerTitle;
  const effectiveLogo = logo ?? (remote?.logoUrl ? { uri: remote.logoUrl } : undefined);
  const effectivePlaceholder = stringOverrides?.composerPlaceholder ?? (remote?.composer.placeholder || strings.composerPlaceholder);
  const effectiveWelcome = stringOverrides?.emptySubtitle ?? (remote?.welcomeMessage || undefined);

  useEffect(() => {
    onConversationChange?.(chat.conversation);
  }, [chat.conversation, onConversationChange]);

  useEffect(() => {
    const activeError = chat.error ?? sync.error;
    if (activeError) onError?.(activeError);
  }, [chat.error, sync.error, onError]);

  const isAcceptedBlocked =
    acceptedBlockedId !== null && chat.conversation?.id === acceptedBlockedId;

  const Header = components.Header ?? DefaultChatHeader;
  const MessageBubble = components.MessageBubble ?? DefaultMessageBubble;
  const Composer = components.Composer ?? DefaultComposer;
  const TypingIndicator = components.TypingIndicator ?? DefaultTypingIndicator;
  const ConnectionBanner = components.ConnectionBanner ?? DefaultConnectionBanner;
  const HandoffControls = components.HandoffControls ?? DefaultHandoffControls;
  const LoadingState = components.LoadingState ?? DefaultLoadingState;
  const EmptyState = components.EmptyState ?? DefaultEmptyState;
  const ErrorState = components.ErrorState ?? DefaultErrorState;

  const subtitle = (() => {
    if (chat.conversation?.status === 'closed') return strings.headerSubtitleClosed;
    if (chat.conversation?.status === 'human_active') return strings.headerSubtitleHumanActive;
    if (chat.conversation?.status === 'pending_human') return strings.headerSubtitlePendingHuman;
    return strings.headerSubtitleAi;
  })();

  const handleSend = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void chat.send(text, consent ? { consent } : undefined);
  };

  const handleReturnToAi = () => {
    void chat.returnToAi();
  };

  const isClosed = chat.mode === 'closed';
  const isComposerDisabled = sync.state.status === 'revoked' || sync.state.status === 'error';

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.colors.background }, style]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <Header
        title={effectiveTitle}
        subtitle={subtitle}
        mode={chat.mode}
        conversation={chat.conversation}
        status={sync.state.status}
        logo={effectiveLogo}
        showNewChatButton={showNewChatButton}
        onNewChat={() => {
          setAcceptedBlockedId(null);
          chat.startNewConversation();
        }}
        onPressHistory={onPressHistory}
        theme={theme}
        strings={strings}
      />

      <ConnectionBanner
        status={sync.state.status}
        error={sync.error}
        onRetryInit={() => void sync.initialize()}
        onResetDevice={() => void sync.resetDevice()}
        theme={theme}
        strings={strings}
      />

      <View style={styles.body}>
        <MessageList
          messages={chat.messages}
          isLoadingHistory={chat.isLoadingHistory}
          isLoadingMore={chat.isLoadingMore}
          hasMoreHistory={chat.hasMoreHistory}
          isAssistantTyping={chat.isAssistantTyping}
          {...(effectiveWelcome ? { welcomeMessage: effectiveWelcome } : {})}
          {...(remote?.suggestedQuestions ? { suggestedQuestions: remote.suggestedQuestions } : {})}
          onSelectQuestion={(q) => void chat.send(q, consent ? { consent } : undefined)}
          onLoadMore={() => void chat.loadMoreHistory()}
          onRetry={(localId) => void chat.retry(localId)}
          MessageBubble={MessageBubble}
          TypingIndicator={TypingIndicator}
          LoadingState={LoadingState}
          EmptyState={EmptyState}
          theme={theme}
          strings={strings}
          contentContainerStyle={contentContainerStyle}
        />
      </View>

      {chat.error ? (
        <ErrorState
          error={chat.error}
          onRetry={() => void chat.reload()}
          onDismiss={() => {
            if (chat.conversation && chat.error?.serverCode === 'HANDOFF_ALREADY_ACCEPTED') {
              setAcceptedBlockedId(chat.conversation.id);
            }
            chat.clearError();
          }}
          theme={theme}
          strings={strings}
        />
      ) : null}

      {effectiveShowHandoff ? (
        <HandoffControls
          conversation={chat.conversation}
          mode={chat.mode}
          isSending={chat.isSending}
          returnToAiBlocked={isAcceptedBlocked || chat.error?.serverCode === 'HANDOFF_ALREADY_ACCEPTED'}
          onRequestHuman={() => void chat.requestHuman()}
          onReturnToAi={handleReturnToAi}
          theme={theme}
          strings={strings}
        />
      ) : null}

      <Composer
        value={draft}
        onChangeText={setDraft}
        onSend={handleSend}
        disabled={isComposerDisabled}
        isSending={chat.isSending}
        isClosed={isClosed}
        placeholder={isClosed ? strings.composerClosedPlaceholder : effectivePlaceholder}
        theme={theme}
        strings={strings}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  body: { flex: 1 },
});
