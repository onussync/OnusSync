import type { MessageBubbleProps } from '../types.js';

export function DefaultMessageBubble({ message, onRetry, theme, strings }: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const isOperator = message.role === 'operator';
  const isSystem = message.role === 'system';

  const bubbleBg = isUser
    ? theme.colors.userBubble
    : isOperator
      ? theme.colors.operatorBubble
      : isSystem
        ? theme.colors.systemBubble
        : theme.colors.assistantBubble;

  const bubbleText = isUser
    ? theme.colors.userText
    : isOperator
      ? theme.colors.operatorText
      : isSystem
        ? theme.colors.systemText
        : theme.colors.assistantText;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: isUser ? 'flex-end' : isSystem ? 'center' : 'flex-start',
        marginBottom: theme.spacing.sm,
      }}
    >
      {!isUser && !isSystem && (
        <span
          style={{
            fontSize: theme.typography.fontSizeSm - 1,
            color: theme.colors.textSecondary,
            marginBottom: 2,
            paddingLeft: 4,
          }}
        >
          {isOperator ? strings.roleOperator : strings.roleAssistant}
        </span>
      )}

      <div
        style={{
          maxWidth: isSystem ? '90%' : '80%',
          padding: `${theme.spacing.sm}px ${theme.spacing.md}px`,
          borderRadius: theme.radii.md,
          backgroundColor: bubbleBg,
          color: bubbleText,
          fontSize: theme.typography.fontSizeMd,
          lineHeight: `${theme.typography.lineHeightMd}px`,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          opacity: message.status === 'sending' ? 0.72 : 1,
        }}
      >
        <div>{message.content}</div>

        {message.citations.length > 0 && (
          <div
            style={{
              marginTop: theme.spacing.xs,
              paddingTop: theme.spacing.xs,
              borderTop: `1px solid ${theme.colors.border}`,
              fontSize: theme.typography.fontSizeSm - 1,
              color: isUser ? theme.colors.userText : theme.colors.textSecondary,
            }}
          >
            {message.citations.map((c) => (
              <div key={c.sourceId}>• {c.title}</div>
            ))}
          </div>
        )}
      </div>

      {message.status === 'sending' && (
        <span style={{ fontSize: theme.typography.fontSizeSm - 1, color: theme.colors.textSecondary, marginTop: 2 }}>
          {strings.sendingLabel}
        </span>
      )}

      {message.status === 'failed' && (
        <button
          type="button"
          onClick={() => onRetry(message.localId)}
          style={{
            marginTop: 4,
            padding: 0,
            border: 'none',
            background: 'none',
            color: theme.colors.error,
            fontSize: theme.typography.fontSizeSm,
            fontWeight: theme.typography.fontWeightSemibold,
            cursor: 'pointer',
          }}
        >
          {strings.failedRetryLabel}
        </button>
      )}
    </div>
  );
}
