import type { KeyboardEvent } from 'react';
import type { ComposerProps } from '../types.js';

export function DefaultComposer({
  value,
  onChangeText,
  onSend,
  disabled,
  isSending,
  isClosed,
  isOffline,
  placeholder,
  theme,
  strings,
}: ComposerProps) {
  const canSend = !disabled && !isClosed && !isOffline && value.trim().length > 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (canSend) onSend();
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (canSend) onSend();
      }}
      style={{
        display: 'flex',
        alignItems: 'flex-end',
        gap: theme.spacing.sm,
        padding: theme.spacing.md,
        backgroundColor: theme.colors.surface,
        borderTop: `1px solid ${theme.colors.border}`,
      }}
    >
      <textarea
        rows={1}
        value={value}
        onChange={(e) => onChangeText(e.target.value)}
        onKeyDown={handleKeyDown}
        disabled={disabled || isClosed || isOffline}
        placeholder={placeholder}
        aria-label={placeholder}
        style={{
          flex: 1,
          resize: 'none',
          minHeight: 38,
          maxHeight: 110,
          padding: `${theme.spacing.sm}px ${theme.spacing.md}px`,
          fontFamily: theme.typography.fontFamily,
          fontSize: theme.typography.fontSizeMd,
          lineHeight: `${theme.typography.lineHeightMd}px`,
          color: theme.colors.textPrimary,
          backgroundColor: theme.colors.surfaceElevated,
          border: `1px solid ${theme.colors.border}`,
          borderRadius: theme.radii.md,
          outline: 'none',
        }}
      />

      <button
        type="submit"
        disabled={!canSend}
        style={{
          height: 38,
          padding: `0 ${theme.spacing.lg}px`,
          fontSize: theme.typography.fontSizeMd,
          fontWeight: theme.typography.fontWeightSemibold,
          color: theme.colors.onPrimary,
          backgroundColor: theme.colors.primary,
          border: 'none',
          borderRadius: theme.radii.md,
          cursor: canSend ? 'pointer' : 'not-allowed',
          opacity: canSend ? 1 : 0.5,
          flexShrink: 0,
        }}
      >
        {isSending ? strings.sendingLabel : strings.sendLabel}
      </button>
    </form>
  );
}
