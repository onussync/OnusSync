import { useEffect, useMemo, useRef, useState } from 'react';
import { useOnusChat } from '../../react/useOnusChat.js';
import { useOnusSync } from '../../react/useOnusSync.js';
import { resolveStrings } from '../i18n/resolve.js';
import { createOnusTheme } from '../theme/defaults.js';
import { resolveTheme } from '../theme/resolve.js';
import type { OnusChatProps } from '../types.js';
import { DefaultChatHeader } from './ChatHeader.js';
import { DefaultComposer } from './Composer.js';
import { DefaultHandoffControls } from './HandoffControls.js';
import { DefaultMessageBubble } from './MessageBubble.js';
import { OnusConversationHistory } from './OnusConversationHistory.js';
import {
  DefaultConnectionBanner,
  DefaultEmptyState,
  DefaultErrorState,
  DefaultLoadingState,
} from './StateViews.js';
import { DefaultTypingIndicator } from './TypingIndicator.js';

export function OnusChat({
  variant = 'inline',
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  theme: themeInput,
  primaryColor,
  secondaryColor,
  locale,
  strings: stringOverrides,
  title,
  welcomeMessage,
  suggestedQuestions,
  logo,
  showHandoffControls = true,
  showNewChatButton = true,
  showHistoryButton = true,
  useRemoteConfig = true,
  consent,
  components,
  onConversationChange,
  onError,
  className,
  style,
  ...chatOptions
}: OnusChatProps) {
  const { state, uiConfig, assistant, isReady, isOffline, initialize } = useOnusSync();
  const chat = useOnusChat({ ...chatOptions, loadConversationList: showHistoryButton });

  const [draft, setDraft] = useState('');
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [blockedConversationId, setBlockedConversationId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const returnToAiBlocked = blockedConversationId !== null && blockedConversationId === chat.conversation?.id;

  const isOpen = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const remote = useRemoteConfig ? uiConfig : null;
  const resolvedLocale = locale ?? remote?.language ?? 'en';
  const strings = useMemo(() => resolveStrings(resolvedLocale, stringOverrides), [resolvedLocale, stringOverrides]);

  const theme = useMemo(() => {
    const baseTheme = resolveTheme(themeInput ?? remote?.theme ?? 'light');
    const resolvedPrimary = primaryColor ?? (!themeInput && remote?.primaryColor ? remote.primaryColor : undefined);
    const resolvedSecondary = secondaryColor ?? (!themeInput && remote?.secondaryColor ? remote.secondaryColor : undefined);
    const radiusOverride = !themeInput && remote?.composer.borderRadius !== undefined ? { md: remote.composer.borderRadius } : undefined;

    if (!resolvedPrimary && !resolvedSecondary && !radiusOverride) return baseTheme;

    return createOnusTheme(baseTheme, {
      colors: {
        ...(resolvedPrimary ? { primary: resolvedPrimary, userBubble: resolvedPrimary } : {}),
        ...(resolvedSecondary ? { secondary: resolvedSecondary } : {}),
      },
      ...(radiusOverride ? { radii: radiusOverride } : {}),
    });
  }, [primaryColor, remote, secondaryColor, themeInput]);

  useEffect(() => {
    onConversationChange?.(chat.conversation);
  }, [chat.conversation, onConversationChange]);

  const activeError = state.error ?? chat.error;
  useEffect(() => {
    if (activeError) onError?.(activeError);
  }, [activeError, onError]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat.messages.length, chat.isAssistantTyping]);

  const Header = components?.Header ?? DefaultChatHeader;
  const MessageBubble = components?.MessageBubble ?? DefaultMessageBubble;
  const Composer = components?.Composer ?? DefaultComposer;
  const TypingIndicator = components?.TypingIndicator ?? DefaultTypingIndicator;
  const ConnectionBanner = components?.ConnectionBanner ?? DefaultConnectionBanner;
  const HandoffControls = components?.HandoffControls ?? DefaultHandoffControls;
  const LoadingState = components?.LoadingState ?? DefaultLoadingState;
  const EmptyState = components?.EmptyState ?? DefaultEmptyState;
  const ErrorState = components?.ErrorState ?? DefaultErrorState;

  const resolvedTitle = title ?? (remote?.headerTitle || assistant?.name || strings.headerTitle);
  const resolvedWelcome = welcomeMessage ?? (remote?.welcomeMessage || assistant?.greetingMessage || strings.emptySubtitle);
  const resolvedQuestions = suggestedQuestions ?? remote?.suggestedQuestions ?? [];
  const resolvedLogo = logo ?? remote?.logoUrl ?? undefined;
  const showHandoff = showHandoffControls && (remote?.showHandoff ?? true);

  const subtitle =
    chat.mode === 'closed'
      ? strings.headerSubtitleClosed
      : chat.conversation?.status === 'pending_human'
        ? strings.headerSubtitlePendingHuman
        : chat.conversation?.status === 'human_active'
          ? strings.headerSubtitleHumanActive
          : strings.headerSubtitleAi;

  const placeholder =
    chat.mode === 'closed'
      ? strings.composerClosedPlaceholder
      : isOffline
        ? strings.composerOfflinePlaceholder
        : remote?.composer.placeholder || strings.composerPlaceholder;

  const handleSend = async (textToSend?: string) => {
    const content = (textToSend ?? draft).trim();
    if (!content) return;
    if (!textToSend) setDraft('');
    await chat.send(content, consent ? { consent } : undefined);
  };

  const handleReturnToAi = async () => {
    const ok = await chat.returnToAi();
    if (!ok && chat.error?.code === 'HANDOFF_ALREADY_ACCEPTED' && chat.conversation?.id) {
      setBlockedConversationId(chat.conversation.id);
    }
  };

  const panel = (
    <section
      className={className}
      aria-label={resolvedTitle}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: variant === 'floating' ? 380 : '100%',
        maxWidth: '100%',
        height: variant === 'floating' ? 560 : 520,
        backgroundColor: theme.colors.background,
        color: theme.colors.textPrimary,
        fontFamily: theme.typography.fontFamily,
        border: `1px solid ${theme.colors.border}`,
        borderRadius: theme.radii.md,
        overflow: 'hidden',
        boxShadow: variant === 'floating' ? '0 18px 40px rgba(15, 23, 42, 0.18)' : undefined,
        ...style,
      }}
    >
      <Header
        title={resolvedTitle}
        subtitle={subtitle}
        mode={chat.mode}
        conversation={chat.conversation}
        status={state.status}
        logo={resolvedLogo}
        showNewChatButton={showNewChatButton}
        onNewChat={() => {
          setIsHistoryOpen(false);
          chat.startNewConversation();
        }}
        onToggleHistory={
          showHistoryButton
            ? () => {
                const next = !isHistoryOpen;
                setIsHistoryOpen(next);
                if (next) void chat.loadConversations();
              }
            : undefined
        }
        isHistoryOpen={isHistoryOpen}
        onClose={variant === 'floating' ? () => setOpen(false) : undefined}
        theme={theme}
        strings={strings}
      />

      <ConnectionBanner
        status={state.status}
        error={activeError}
        onRetryInit={() => void initialize()}
        onDismissError={chat.clearError}
        theme={theme}
        strings={strings}
      />

      {isHistoryOpen ? (
        <OnusConversationHistory
          conversations={chat.conversations}
          isLoading={chat.isLoadingConversations}
          hasMore={chat.hasMoreConversations}
          selectedConversationId={chat.conversation?.id}
          onSelectConversation={(conv) => {
            setIsHistoryOpen(false);
            void chat.selectConversation(conv.id);
          }}
          onLoadMore={() => void chat.loadMoreConversations()}
          theme={theme}
          locale={resolvedLocale}
          strings={stringOverrides}
        />
      ) : (
        <>
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              overflowY: 'auto',
              padding: theme.spacing.md,
            }}
          >
            {chat.hasMoreHistory && (
              <button
                type="button"
                disabled={chat.isLoadingMore}
                onClick={() => void chat.loadMoreHistory()}
                style={{
                  alignSelf: 'center',
                  marginBottom: theme.spacing.sm,
                  padding: `${theme.spacing.xs}px ${theme.spacing.md}px`,
                  fontSize: theme.typography.fontSizeSm,
                  color: theme.colors.primary,
                  backgroundColor: theme.colors.surface,
                  border: `1px solid ${theme.colors.border}`,
                  borderRadius: theme.radii.pill,
                  cursor: chat.isLoadingMore ? 'not-allowed' : 'pointer',
                }}
              >
                {strings.loadMoreLabel}
              </button>
            )}

            {chat.isLoadingHistory && chat.messages.length === 0 ? (
              <LoadingState message={strings.loadingHistory} theme={theme} />
            ) : chat.error && chat.messages.length === 0 && isReady ? (
              <ErrorState
                error={chat.error}
                onRetry={() => void chat.reload()}
                onDismiss={chat.clearError}
                theme={theme}
                strings={strings}
              />
            ) : chat.messages.length === 0 ? (
              <EmptyState
                title={strings.emptyTitle}
                subtitle={resolvedWelcome}
                suggestedQuestions={resolvedQuestions}
                onSelectQuestion={(q) => void handleSend(q)}
                theme={theme}
              />
            ) : (
              chat.messages.map((message) => (
                <MessageBubble
                  key={message.localId}
                  message={message}
                  onRetry={(id) => void chat.retry(id)}
                  theme={theme}
                  strings={strings}
                />
              ))
            )}

            <div ref={messagesEndRef} />
          </div>

          <TypingIndicator visible={chat.isAssistantTyping} theme={theme} strings={strings} />

          {showHandoff && (
            <HandoffControls
              conversation={chat.conversation}
              mode={chat.mode}
              isSending={chat.isSending}
              returnToAiBlocked={returnToAiBlocked}
              onRequestHuman={() => void chat.requestHuman()}
              onReturnToAi={() => void handleReturnToAi()}
              theme={theme}
              strings={strings}
            />
          )}

          <Composer
            value={draft}
            onChangeText={setDraft}
            onSend={() => void handleSend()}
            disabled={!isReady}
            isSending={chat.isSending}
            isClosed={chat.mode === 'closed'}
            isOffline={isOffline}
            placeholder={placeholder}
            theme={theme}
            strings={strings}
          />
        </>
      )}
    </section>
  );

  if (variant === 'inline') {
    return panel;
  }

  return (
    <div
      style={{
        position: 'fixed',
        right: 20,
        bottom: 20,
        zIndex: 9999,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: 12,
      }}
    >
      {isOpen && panel}
      <button
        type="button"
        onClick={() => setOpen(!isOpen)}
        aria-label={isOpen ? strings.closeChatLabel : strings.openChatLabel}
        style={{
          height: 52,
          padding: '0 18px',
          borderRadius: theme.radii.pill,
          border: 'none',
          backgroundColor: theme.colors.primary,
          color: theme.colors.onPrimary,
          fontFamily: theme.typography.fontFamily,
          fontSize: theme.typography.fontSizeMd,
          fontWeight: theme.typography.fontWeightSemibold,
          cursor: 'pointer',
          boxShadow: '0 10px 25px rgba(15, 23, 42, 0.22)',
        }}
      >
        {isOpen ? strings.closeChatLabel : resolvedTitle}
      </button>
    </div>
  );
}
