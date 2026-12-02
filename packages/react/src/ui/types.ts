import type { ComponentType, CSSProperties, ReactNode } from 'react';
import type { OnusSyncError } from '../errors.js';
import type { ChatMessage, ChatMode, UseOnusChatOptions } from '../react/useOnusChat.js';
import type { Conversation, MessageConsent, OnusSyncStatus } from '../types.js';
import type { OnusLocale, OnusStrings } from './i18n/types.js';
import type { OnusTheme, OnusThemeMode, OnusThemeOverride } from './theme/types.js';

export interface ChatHeaderProps {
  title: string;
  subtitle: string;
  mode: ChatMode;
  conversation: Conversation | null;
  status: OnusSyncStatus;
  logo?: string | ReactNode;
  showNewChatButton: boolean;
  onNewChat: () => void;
  onToggleHistory?: () => void;
  isHistoryOpen?: boolean;
  onClose?: () => void;
  theme: OnusTheme;
  strings: OnusStrings;
}

export interface MessageBubbleProps {
  message: ChatMessage;
  onRetry: (localId: string) => void;
  theme: OnusTheme;
  strings: OnusStrings;
}

export interface ComposerProps {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  disabled: boolean;
  isSending: boolean;
  isClosed: boolean;
  isOffline: boolean;
  placeholder: string;
  theme: OnusTheme;
  strings: OnusStrings;
}

export interface TypingIndicatorProps {
  visible: boolean;
  theme: OnusTheme;
  strings: OnusStrings;
}

export interface ConnectionBannerProps {
  status: OnusSyncStatus;
  error: OnusSyncError | null;
  onRetryInit: () => void;
  onDismissError?: () => void;
  theme: OnusTheme;
  strings: OnusStrings;
}

export interface HandoffControlsProps {
  conversation: Conversation | null;
  mode: ChatMode;
  isSending: boolean;
  returnToAiBlocked: boolean;
  onRequestHuman: () => void;
  onReturnToAi: () => void;
  theme: OnusTheme;
  strings: OnusStrings;
}

export interface LoadingStateProps {
  message: string;
  theme: OnusTheme;
}

export interface EmptyStateProps {
  title: string;
  subtitle: string;
  suggestedQuestions?: string[];
  onSelectQuestion?: (question: string) => void;
  theme: OnusTheme;
}

export interface ErrorStateProps {
  error: OnusSyncError;
  onRetry?: () => void;
  onDismiss?: () => void;
  theme: OnusTheme;
  strings: OnusStrings;
}

export interface OnusChatComponents {
  Header?: ComponentType<ChatHeaderProps>;
  MessageBubble?: ComponentType<MessageBubbleProps>;
  Composer?: ComponentType<ComposerProps>;
  TypingIndicator?: ComponentType<TypingIndicatorProps>;
  ConnectionBanner?: ComponentType<ConnectionBannerProps>;
  HandoffControls?: ComponentType<HandoffControlsProps>;
  LoadingState?: ComponentType<LoadingStateProps>;
  EmptyState?: ComponentType<EmptyStateProps>;
  ErrorState?: ComponentType<ErrorStateProps>;
}

export interface OnusChatProps extends UseOnusChatOptions {
  /** Display inline in a container or as a floating bottom-right launcher widget. Default `'inline'`. */
  variant?: 'inline' | 'floating';
  /** Initial open state when `variant === 'floating'`. Default `false`. */
  defaultOpen?: boolean;
  /** Controlled open state when `variant === 'floating'`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Theme preset ('light' | 'dark'), full OnusTheme, or partial override. */
  theme?: OnusThemeMode | OnusTheme | OnusThemeOverride;
  /** Brand primary color shortcut (overrides theme primary and user bubble color). */
  primaryColor?: string;
  /** Brand secondary color shortcut. */
  secondaryColor?: string;
  /** Built-in UI language ('en' | 'ta'). Default `'en'`. */
  locale?: OnusLocale;
  /** Override individual UI strings. */
  strings?: Partial<OnusStrings>;
  /** Custom header title; defaults to remote config or `strings.headerTitle`. */
  title?: string;
  /** Custom welcome message shown in empty state; defaults to remote config or `strings.emptySubtitle`. */
  welcomeMessage?: string;
  /** Suggested questions shown as quick-reply chips in empty state. */
  suggestedQuestions?: string[];
  /** Brand logo image URL or custom React node rendered in the header. */
  logo?: string | ReactNode;
  /** Show "Talk to a person" / "Back to AI" handoff controls. Default `true`. */
  showHandoffControls?: boolean;
  /** Show "New chat" button in the header. Default `true`. */
  showNewChatButton?: boolean;
  /** Show built-in conversation history toggle in the header. Default `true`. */
  showHistoryButton?: boolean;
  /** Apply remote UI configuration fetched from the backend when available. Default `true`. */
  useRemoteConfig?: boolean;
  /** Optional consent metadata attached to outgoing messages. */
  consent?: MessageConsent;
  /** Replace any built-in UI subcomponent. */
  components?: OnusChatComponents;
  /** Called whenever the active conversation changes. */
  onConversationChange?: (conversation: Conversation | null) => void;
  /** Called when an SDK error occurs in the chat view. */
  onError?: (error: OnusSyncError) => void;
  className?: string;
  style?: CSSProperties;
}

export interface OnusConversationHistoryProps {
  conversations: Conversation[];
  isLoading: boolean;
  hasMore: boolean;
  selectedConversationId?: string | null;
  onSelectConversation: (conversation: Conversation) => void;
  onLoadMore?: () => void;
  onRefresh?: () => void;
  theme?: OnusThemeMode | OnusTheme | OnusThemeOverride;
  locale?: OnusLocale;
  strings?: Partial<OnusStrings>;
  renderItem?: (info: { conversation: Conversation; selected: boolean; onClick: () => void }) => ReactNode;
  className?: string;
  style?: CSSProperties;
}
