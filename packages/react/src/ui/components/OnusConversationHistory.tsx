import type { Conversation } from '../../types.js';
import { resolveStrings } from '../i18n/resolve.js';
import type { OnusStrings } from '../i18n/types.js';
import { resolveTheme } from '../theme/resolve.js';
import type { OnusConversationHistoryProps } from '../types.js';

function statusLabel(status: Conversation['status'], strings: OnusStrings): string {
  switch (status) {
    case 'active':
      return strings.historyStatusActive;
    case 'pending_human':
      return strings.historyStatusPendingHuman;
    case 'human_active':
      return strings.historyStatusHumanActive;
    case 'closed':
      return strings.historyStatusClosed;
  }
}

export function OnusConversationHistory({
  conversations,
  isLoading,
  hasMore,
  selectedConversationId,
  onSelectConversation,
  onLoadMore,
  theme: themeInput,
  locale = 'en',
  strings: stringOverrides,
  renderItem,
  className,
  style,
}: OnusConversationHistoryProps) {
  const theme = resolveTheme(themeInput);
  const strings = resolveStrings(locale, stringOverrides);

  return (
    <div
      className={className}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        backgroundColor: theme.colors.background,
        color: theme.colors.textPrimary,
        fontFamily: theme.typography.fontFamily,
        overflowY: 'auto',
        padding: theme.spacing.md,
        gap: theme.spacing.xs,
        ...style,
      }}
    >
      {isLoading && conversations.length === 0 && (
        <div style={{ padding: theme.spacing.lg, textAlign: 'center', color: theme.colors.textSecondary }}>
          {strings.loadingHistory}
        </div>
      )}

      {!isLoading && conversations.length === 0 && (
        <div style={{ padding: theme.spacing.lg, textAlign: 'center' }}>
          <div style={{ fontWeight: theme.typography.fontWeightSemibold, marginBottom: 4 }}>
            {strings.historyEmptyTitle}
          </div>
          <div style={{ fontSize: theme.typography.fontSizeSm, color: theme.colors.textSecondary }}>
            {strings.historyEmptySubtitle}
          </div>
        </div>
      )}

      {conversations.map((conversation) => {
        const selected = conversation.id === selectedConversationId;
        const onClick = () => onSelectConversation(conversation);

        if (renderItem) {
          return <div key={conversation.id}>{renderItem({ conversation, selected, onClick })}</div>;
        }

        const timestamp = conversation.lastMessageAt ?? conversation.createdAt;
        return (
          <button
            key={conversation.id}
            type="button"
            onClick={onClick}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: theme.spacing.sm,
              width: '100%',
              textAlign: 'left',
              padding: theme.spacing.md,
              backgroundColor: selected ? theme.colors.surfaceElevated : theme.colors.surface,
              border: `1px solid ${selected ? theme.colors.primary : theme.colors.border}`,
              borderRadius: theme.radii.md,
              cursor: 'pointer',
              color: theme.colors.textPrimary,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: theme.typography.fontSizeMd, fontWeight: theme.typography.fontWeightSemibold }}>
                {statusLabel(conversation.status, strings)}
              </div>
              <div style={{ fontSize: theme.typography.fontSizeSm, color: theme.colors.textSecondary }}>
                {conversation.messageCount} msgs • {new Date(timestamp).toLocaleDateString()}
              </div>
            </div>
            <span style={{ fontSize: theme.typography.fontSizeSm, color: theme.colors.primary }}>→</span>
          </button>
        );
      })}

      {hasMore && onLoadMore && (
        <button
          type="button"
          disabled={isLoading}
          onClick={onLoadMore}
          style={{
            marginTop: theme.spacing.sm,
            padding: `${theme.spacing.xs}px ${theme.spacing.md}px`,
            fontSize: theme.typography.fontSizeSm,
            fontWeight: theme.typography.fontWeightSemibold,
            color: theme.colors.primary,
            backgroundColor: theme.colors.surface,
            border: `1px solid ${theme.colors.border}`,
            borderRadius: theme.radii.sm,
            cursor: isLoading ? 'not-allowed' : 'pointer',
            alignSelf: 'center',
          }}
        >
          {strings.historyLoadMore}
        </button>
      )}
    </div>
  );
}
