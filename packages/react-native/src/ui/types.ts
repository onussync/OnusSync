import type { ComponentType, ReactNode } from 'react';
import type { ImageSourcePropType, StyleProp, TextStyle, ViewStyle } from 'react-native';
import type { OnusSyncError } from '../errors';
import type { ChatMessage, ChatMode, UseOnusChatOptions } from '../react/useOnusChat';
import type { Conversation, MessageConsent, OnusSyncStatus } from '../types';
import type { OnusLocale, OnusStrings } from './i18n/types';
import type { OnusTheme, OnusThemeMode, OnusThemeOverride } from './theme/types';

export interface ChatHeaderProps {
  title: string;
  subtitle: string;
  mode: ChatMode;
  conversation: Conversation | null;
  status: OnusSyncStatus;
  logo?: ImageSourcePropType | ReactNode;
  showNewChatButton: boolean;
  onNewChat: () => void;
  onPressHistory?: () => void;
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
  onResetDevice: () => void;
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

export interface OnusChatViewProps extends UseOnusChatOptions {
  /** Theme preset ('light' | 'dark'), full OnusTheme, or partial override. */
  theme?: OnusThemeMode | OnusTheme | OnusThemeOverride;
  /** Built-in UI language ('en' | 'ta'). Default 'en'. */
  locale?: OnusLocale;
  /** Override individual UI strings. */
  strings?: Partial<OnusStrings>;
  /** Custom header title; defaults to `strings.headerTitle`. */
  title?: string;
  /** Optional brand logo image source or custom React node rendered in the header. */
  logo?: ImageSourcePropType | ReactNode;
  /** Show "Talk to a person" / "Back to AI" handoff controls. Default true. */
  showHandoffControls?: boolean;
  /** Show "New chat" button in the header. Default true. */
  showNewChatButton?: boolean;
  /** Apply remote UI configuration fetched from the backend when available. Default true. */
  useRemoteConfig?: boolean;
  /** Optional callback when the user taps a history button in the header. */
  onPressHistory?: () => void;
  /** Optional consent metadata attached to outgoing messages. */
  consent?: MessageConsent;
  /** Replace any built-in UI subcomponent. */
  components?: OnusChatComponents;
  /** Called whenever the active conversation changes. */
  onConversationChange?: (conversation: Conversation | null) => void;
  /** Called when an SDK error occurs in the chat view. */
  onError?: (error: OnusSyncError) => void;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  headerStyle?: StyleProp<ViewStyle>;
  headerTitleStyle?: StyleProp<TextStyle>;
}

export interface OnusConversationHistoryViewProps {
  onSelectConversation: (conversation: Conversation) => void;
  theme?: OnusThemeMode | OnusTheme | OnusThemeOverride;
  locale?: OnusLocale;
  strings?: Partial<OnusStrings>;
  pageSize?: number;
  selectedConversationId?: string | null;
  renderItem?: (info: { conversation: Conversation; selected: boolean; onPress: () => void }) => ReactNode;
  EmptyState?: ComponentType<EmptyStateProps>;
  ErrorState?: ComponentType<ErrorStateProps>;
  LoadingState?: ComponentType<LoadingStateProps>;
  style?: StyleProp<ViewStyle>;
}
