import type { TypingIndicatorProps } from '../types.js';

export function DefaultTypingIndicator({ visible, theme, strings }: TypingIndicatorProps) {
  if (!visible) return null;

  return (
    <div
      style={{
        padding: `${theme.spacing.xs}px ${theme.spacing.lg}px`,
        fontSize: theme.typography.fontSizeSm,
        color: theme.colors.textSecondary,
        fontStyle: 'italic',
      }}
    >
      {strings.typingIndicator}
    </div>
  );
}
