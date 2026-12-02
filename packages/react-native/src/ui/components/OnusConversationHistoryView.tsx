import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { OnusSyncError } from '../../errors';
import { useOnusSync } from '../../react/useOnusSync';
import type { Conversation, ConversationStatus } from '../../types';
import { resolveStrings } from '../i18n/resolve';
import type { OnusStrings } from '../i18n/types';
import { resolveTheme } from '../theme/resolve';
import type { OnusConversationHistoryViewProps } from '../types';
import { DefaultEmptyState, DefaultErrorState, DefaultLoadingState } from './StateViews';

function statusLabel(status: ConversationStatus, strings: OnusStrings): string {
  switch (status) {
    case 'pending_human':
      return strings.historyStatusPendingHuman;
    case 'human_active':
      return strings.historyStatusHumanActive;
    case 'closed':
      return strings.historyStatusClosed;
    default:
      return strings.historyStatusActive;
  }
}

export function OnusConversationHistoryView({
  onSelectConversation,
  theme: themeProp,
  locale = 'en',
  strings: stringOverrides,
  pageSize = 20,
  selectedConversationId,
  renderItem,
  EmptyState = DefaultEmptyState,
  ErrorState = DefaultErrorState,
  LoadingState = DefaultLoadingState,
  style,
}: OnusConversationHistoryViewProps) {
  const { client, isReady } = useOnusSync();
  const theme = useMemo(() => resolveTheme(themeProp), [themeProp]);
  const strings = useMemo(() => resolveStrings(locale, stringOverrides), [locale, stringOverrides]);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<OnusSyncError | null>(null);

  const loadInitial = useCallback(async () => {
    if (!client || !isReady) return;
    setLoading(true);
    setError(null);
    try {
      const page = await client.conversations.list({ limit: pageSize });
      setConversations(page.conversations);
      setNextCursor(page.nextCursor);
    } catch (cause) {
      setError(cause instanceof OnusSyncError ? cause : new OnusSyncError('UNKNOWN', 'Failed to load conversations.', { cause }));
    } finally {
      setLoading(false);
    }
  }, [client, isReady, pageSize]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) return loadInitial();
      return undefined;
    });
    return () => {
      active = false;
    };
  }, [loadInitial]);

  const loadMore = async () => {
    if (!client || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await client.conversations.list({ limit: pageSize, cursor: nextCursor });
      setConversations((prev) => [...prev, ...page.conversations]);
      setNextCursor(page.nextCursor);
    } catch (cause) {
      setError(cause instanceof OnusSyncError ? cause : new OnusSyncError('UNKNOWN', 'Failed to load more conversations.', { cause }));
    } finally {
      setLoadingMore(false);
    }
  };

  if (loading && conversations.length === 0) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }, style]}>
        <LoadingState message={strings.loadingHistory} theme={theme} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }, style]}>
      {error ? (
        <ErrorState error={error} onRetry={() => void loadInitial()} onDismiss={() => setError(null)} theme={theme} strings={strings} />
      ) : null}

      <FlatList
        data={conversations}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[
          styles.list,
          { padding: theme.spacing.md },
          conversations.length === 0 ? styles.emptyContainer : undefined,
        ]}
        ListEmptyComponent={
          <EmptyState title={strings.historyEmptyTitle} subtitle={strings.historyEmptySubtitle} theme={theme} />
        }
        renderItem={({ item }) => {
          const selected = selectedConversationId === item.id;
          const onPress = () => onSelectConversation(item);
          if (renderItem) return <>{renderItem({ conversation: item, selected, onPress })}</>;

          return (
            <Pressable
              onPress={onPress}
              accessibilityRole="button"
              style={[
                styles.row,
                {
                  backgroundColor: selected ? theme.colors.surfaceElevated : theme.colors.surface,
                  borderColor: selected ? theme.colors.primary : theme.colors.border,
                  borderRadius: theme.radii.md,
                  padding: theme.spacing.md,
                  marginBottom: theme.spacing.sm,
                },
              ]}
            >
              <View style={styles.rowHeader}>
                <Text
                  style={{
                    color: theme.colors.textPrimary,
                    fontSize: theme.typography.fontSizeMd,
                    fontWeight: theme.typography.fontWeightSemibold,
                    fontFamily: theme.typography.fontFamily,
                  }}
                >
                  {statusLabel(item.status, strings)}
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.typography.fontSizeSm }}>
                  {item.messageCount}
                </Text>
              </View>
              <Text style={{ color: theme.colors.textSecondary, fontSize: theme.typography.fontSizeSm, marginTop: 4 }}>
                {item.lastMessageAt ?? item.createdAt}
              </Text>
            </Pressable>
          );
        }}
        ListFooterComponent={
          nextCursor ? (
            <Pressable
              onPress={() => void loadMore()}
              disabled={loadingMore}
              accessibilityRole="button"
              style={[
                styles.loadMore,
                { borderColor: theme.colors.border, borderRadius: theme.radii.pill, opacity: loadingMore ? 0.5 : 1 },
              ]}
            >
              <Text style={{ color: theme.colors.primary, fontSize: theme.typography.fontSizeSm }}>
                {strings.historyLoadMore}
              </Text>
            </Pressable>
          ) : undefined
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  list: { flexGrow: 1 },
  emptyContainer: { flex: 1, justifyContent: 'center' },
  row: { borderWidth: 1 },
  rowHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  loadMore: { alignSelf: 'center', borderWidth: 1, paddingHorizontal: 14, paddingVertical: 6, marginTop: 8 },
});
