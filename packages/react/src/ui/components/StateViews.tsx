import type {
  ConnectionBannerProps,
  EmptyStateProps,
  ErrorStateProps,
  LoadingStateProps,
} from '../types.js';

export function DefaultConnectionBanner({
  status,
  error,
  onRetryInit,
  onDismissError,
  theme,
  strings,
}: ConnectionBannerProps) {
  let bannerText: string | null = null;
  let actionLabel: string | null = null;
  let onAction: (() => void) | undefined;
  let isErrorBanner = false;

  if (status === 'initializing' || status === 'uninitialized') {
    bannerText = strings.statusConnecting;
  } else if (status === 'offline') {
    bannerText = strings.statusOffline;
  } else if (status === 'expired') {
    bannerText = strings.statusExpired;
    actionLabel = strings.reconnectButton;
    onAction = onRetryInit;
    isErrorBanner = true;
  } else if (status === 'unavailable') {
    bannerText = error?.message || strings.statusUnavailable;
    isErrorBanner = true;
  } else if (status === 'error') {
    bannerText = error?.message || strings.statusError;
    actionLabel = strings.retryButton;
    onAction = onRetryInit;
    isErrorBanner = true;
  } else if (error) {
    bannerText = error.message;
    isErrorBanner = true;
  }

  if (!bannerText) return null;

  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.spacing.sm,
        padding: `${theme.spacing.xs}px ${theme.spacing.lg}px`,
        backgroundColor: isErrorBanner ? theme.colors.banner : theme.colors.surfaceElevated,
        color: isErrorBanner ? theme.colors.bannerText : theme.colors.textSecondary,
        borderBottom: `1px solid ${theme.colors.border}`,
        fontSize: theme.typography.fontSizeSm,
      }}
    >
      <span style={{ flex: 1 }}>{bannerText}</span>

      <div style={{ display: 'flex', alignItems: 'center', gap: theme.spacing.xs }}>
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            style={{
              padding: `2px ${theme.spacing.sm}px`,
              fontSize: theme.typography.fontSizeSm,
              fontWeight: theme.typography.fontWeightSemibold,
              color: theme.colors.onPrimary,
              backgroundColor: theme.colors.primary,
              border: 'none',
              borderRadius: theme.radii.sm,
              cursor: 'pointer',
            }}
          >
            {actionLabel}
          </button>
        )}

        {status === 'ready' && error && onDismissError && (
          <button
            type="button"
            onClick={onDismissError}
            style={{
              padding: `2px ${theme.spacing.xs}px`,
              fontSize: theme.typography.fontSizeSm,
              color: 'inherit',
              backgroundColor: 'transparent',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            {strings.dismissLabel}
          </button>
        )}
      </div>
    </div>
  );
}

export function DefaultLoadingState({ message, theme }: LoadingStateProps) {
  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: theme.spacing.lg,
        color: theme.colors.textSecondary,
        fontSize: theme.typography.fontSizeMd,
      }}
    >
      {message}
    </div>
  );
}

export function DefaultEmptyState({
  title,
  subtitle,
  suggestedQuestions,
  onSelectQuestion,
  theme,
}: EmptyStateProps) {
  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: theme.spacing.lg,
        gap: theme.spacing.sm,
      }}
    >
      <div
        style={{
          fontSize: theme.typography.fontSizeLg,
          fontWeight: theme.typography.fontWeightSemibold,
          color: theme.colors.textPrimary,
        }}
      >
        {title}
      </div>
      <div
        style={{
          fontSize: theme.typography.fontSizeMd,
          color: theme.colors.textSecondary,
          maxWidth: 320,
        }}
      >
        {subtitle}
      </div>

      {suggestedQuestions && suggestedQuestions.length > 0 && onSelectQuestion && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'center',
            gap: theme.spacing.xs,
            marginTop: theme.spacing.sm,
          }}
        >
          {suggestedQuestions.map((question) => (
            <button
              key={question}
              type="button"
              onClick={() => onSelectQuestion(question)}
              style={{
                padding: `${theme.spacing.xs}px ${theme.spacing.md}px`,
                fontSize: theme.typography.fontSizeSm,
                color: theme.colors.primary,
                backgroundColor: theme.colors.surface,
                border: `1px solid ${theme.colors.border}`,
                borderRadius: theme.radii.pill,
                cursor: 'pointer',
              }}
            >
              {question}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function DefaultErrorState({ error, onRetry, onDismiss, theme, strings }: ErrorStateProps) {
  return (
    <div
      role="alert"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: theme.spacing.lg,
        gap: theme.spacing.sm,
      }}
    >
      <div style={{ color: theme.colors.error, fontWeight: theme.typography.fontWeightSemibold }}>
        {error.message}
      </div>
      <div style={{ display: 'flex', gap: theme.spacing.sm }}>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            style={{
              padding: `${theme.spacing.xs}px ${theme.spacing.md}px`,
              fontSize: theme.typography.fontSizeSm,
              fontWeight: theme.typography.fontWeightSemibold,
              color: theme.colors.onPrimary,
              backgroundColor: theme.colors.primary,
              border: 'none',
              borderRadius: theme.radii.sm,
              cursor: 'pointer',
            }}
          >
            {strings.retryButton}
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            style={{
              padding: `${theme.spacing.xs}px ${theme.spacing.md}px`,
              fontSize: theme.typography.fontSizeSm,
              color: theme.colors.textSecondary,
              backgroundColor: theme.colors.surfaceElevated,
              border: `1px solid ${theme.colors.border}`,
              borderRadius: theme.radii.sm,
              cursor: 'pointer',
            }}
          >
            {strings.dismissLabel}
          </button>
        )}
      </div>
    </div>
  );
}
