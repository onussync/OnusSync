import type { ComponentType } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ChatMessage } from '../../react/useOnusChat';
import type { OnusStrings } from '../i18n/types';
import type { OnusTheme } from '../theme/types';
import type { EmptyStateProps, LoadingStateProps, MessageBubbleProps, TypingIndicatorProps } from '../types';

export interface MessageListProps {
  messages: ChatMessage[];
  isLoadingHistory: boolean;
  isLoadingMore: boolean;
  hasMoreHistory: boolean;
  isAssistantTyping: boolean;
  welcomeMessage?: string;
  suggestedQuestions?: string[];
  onSelectQuestion?: (question: string) => void;
  onLoadMore: () => void;
  onRetry: (localId: string) => void;
  MessageBubble: ComponentType<MessageBubbleProps>;
  TypingIndicator: ComponentType<TypingIndicatorProps>;
  LoadingState: ComponentType<LoadingStateProps>;
  EmptyState: ComponentType<EmptyStateProps>;
  theme: OnusTheme;
  strings: OnusStrings;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

export function MessageList({
  messages,
  isLoadingHistory,
  isLoadingMore,
  hasMoreHistory,
  isAssistantTyping,
  welcomeMessage,
  suggestedQuestions,
  onSelectQuestion,
  onLoadMore,
  onRetry,
  MessageBubble,
  TypingIndicator,
  LoadingState,
  EmptyState,
  theme,
  strings,
  contentContainerStyle,
}: MessageListProps) {
  if (isLoadingHistory && messages.length === 0) {
    return <LoadingState message={strings.loadingHistory} theme={theme} />;
  }

  return (
    <FlatList
      data={messages}
      keyExtractor={(item) => item.localId}
      contentContainerStyle={[
        styles.list,
        { paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm },
        messages.length === 0 ? styles.emptyContainer : undefined,
        contentContainerStyle,
      ]}
      renderItem={({ item }) => <MessageBubble message={item} onRetry={onRetry} theme={theme} strings={strings} />}
      ListEmptyComponent={
        <EmptyState
          title={strings.emptyTitle}
          subtitle={welcomeMessage || strings.emptySubtitle}
          {...(suggestedQuestions ? { suggestedQuestions } : {})}
          {...(onSelectQuestion ? { onSelectQuestion } : {})}
          theme={theme}
        />
      }
      ListHeaderComponent={
        hasMoreHistory ? (
          <View style={[styles.loadMoreWrap, { marginBottom: theme.spacing.sm }]}>
            <Pressable
              onPress={onLoadMore}
              disabled={isLoadingMore}
              accessibilityRole="button"
              style={[
                styles.loadMoreBtn,
                { borderColor: theme.colors.border, borderRadius: theme.radii.pill, opacity: isLoadingMore ? 0.5 : 1 },
              ]}
            >
              <Text style={{ color: theme.colors.primary, fontSize: theme.typography.fontSizeSm, fontFamily: theme.typography.fontFamily }}>
                {strings.loadMoreLabel}
              </Text>
            </Pressable>
          </View>
        ) : undefined
      }
      ListFooterComponent={<TypingIndicator visible={isAssistantTyping} theme={theme} strings={strings} />}
    />
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 1 },
  emptyContainer: { flex: 1, justifyContent: 'center' },
  loadMoreWrap: { alignItems: 'center' },
  loadMoreBtn: { borderWidth: 1, paddingHorizontal: 14, paddingVertical: 6 },
});
