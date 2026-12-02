import type { ChatHeaderProps } from '../types.js';

export function DefaultChatHeader({
  title,
  subtitle,
  logo,
  showNewChatButton,
  onNewChat,
  onToggleHistory,
  isHistoryOpen,
  onClose,
  theme,
  strings,
}: ChatHeaderProps) {
  return (
    <header
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.spacing.sm,
        padding: `${theme.spacing.md}px ${theme.spacing.lg}px`,
        backgroundColor: theme.colors.surface,
        borderBottom: `1px solid ${theme.colors.border}`,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: theme.spacing.sm, minWidth: 0 }}>
        {typeof logo === 'string' && logo.length > 0 ? (
          <img
            src={logo}
            alt={title}
            style={{
              width: 32,
              height: 32,
              borderRadius: theme.radii.sm,
              objectFit: 'cover',
              flexShrink: 0,
            }}
          />
        ) : (
          logo ?? null
        )}
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontSize: theme.typography.fontSizeLg,
              fontWeight: theme.typography.fontWeightSemibold,
              color: theme.colors.textPrimary,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {title}
          </div>
          <div
            style={{
              fontSize: theme.typography.fontSizeSm,
              color: theme.colors.textSecondary,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {subtitle}
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: theme.spacing.xs, flexShrink: 0 }}>
        {onToggleHistory && (
          <button
            type="button"
            onClick={onToggleHistory}
            aria-pressed={Boolean(isHistoryOpen)}
            style={{
              padding: `${theme.spacing.xs}px ${theme.spacing.sm}px`,
              fontSize: theme.typography.fontSizeSm,
              fontWeight: theme.typography.fontWeightSemibold,
              color: isHistoryOpen ? theme.colors.onPrimary : theme.colors.textPrimary,
              backgroundColor: isHistoryOpen ? theme.colors.primary : theme.colors.surfaceElevated,
              border: `1px solid ${theme.colors.border}`,
              borderRadius: theme.radii.sm,
              cursor: 'pointer',
            }}
          >
            {strings.historyTitle}
          </button>
        )}

        {showNewChatButton && (
          <button
            type="button"
            onClick={onNewChat}
            style={{
              padding: `${theme.spacing.xs}px ${theme.spacing.sm}px`,
              fontSize: theme.typography.fontSizeSm,
              fontWeight: theme.typography.fontWeightSemibold,
              color: theme.colors.textPrimary,
              backgroundColor: theme.colors.surfaceElevated,
              border: `1px solid ${theme.colors.border}`,
              borderRadius: theme.radii.sm,
              cursor: 'pointer',
            }}
          >
            {strings.newChatLabel}
          </button>
        )}

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={strings.closeChatLabel}
            style={{
              width: 28,
              height: 28,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: theme.typography.fontSizeMd,
              color: theme.colors.textSecondary,
              backgroundColor: 'transparent',
              border: 'none',
              borderRadius: theme.radii.sm,
              cursor: 'pointer',
            }}
          >
            ✕
          </button>
        )}
      </div>
    </header>
  );
}
