import type { HandoffControlsProps } from '../types.js';

export function DefaultHandoffControls({
  conversation,
  mode,
  isSending,
  returnToAiBlocked,
  onRequestHuman,
  onReturnToAi,
  theme,
  strings,
}: HandoffControlsProps) {
  if (mode === 'closed') return null;

  const isPendingHuman = conversation?.status === 'pending_human';
  const isHumanActive = conversation?.status === 'human_active';

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.spacing.sm,
        padding: `${theme.spacing.xs}px ${theme.spacing.lg}px`,
        backgroundColor: theme.colors.surfaceElevated,
        borderTop: `1px solid ${theme.colors.border}`,
        fontSize: theme.typography.fontSizeSm,
      }}
    >
      <span style={{ color: theme.colors.textSecondary }}>
        {isPendingHuman
          ? strings.handoffPendingNotice
          : isHumanActive
            ? returnToAiBlocked
              ? strings.handoffAcceptedNotice
              : strings.handoffActiveNotice
            : null}
      </span>

      {mode === 'ai' ? (
        <button
          type="button"
          disabled={isSending}
          onClick={onRequestHuman}
          style={{
            padding: `4px ${theme.spacing.sm}px`,
            fontSize: theme.typography.fontSizeSm,
            fontWeight: theme.typography.fontWeightSemibold,
            color: theme.colors.primary,
            backgroundColor: 'transparent',
            border: `1px solid ${theme.colors.primary}`,
            borderRadius: theme.radii.sm,
            cursor: isSending ? 'not-allowed' : 'pointer',
            marginLeft: 'auto',
          }}
        >
          {strings.talkToHumanLabel}
        </button>
      ) : (
        <button
          type="button"
          disabled={isSending || returnToAiBlocked}
          onClick={onReturnToAi}
          style={{
            padding: `4px ${theme.spacing.sm}px`,
            fontSize: theme.typography.fontSizeSm,
            fontWeight: theme.typography.fontWeightSemibold,
            color: theme.colors.secondary,
            backgroundColor: 'transparent',
            border: `1px solid ${theme.colors.secondary}`,
            borderRadius: theme.radii.sm,
            cursor: isSending || returnToAiBlocked ? 'not-allowed' : 'pointer',
            opacity: returnToAiBlocked ? 0.5 : 1,
            marginLeft: 'auto',
          }}
        >
          {strings.returnToAiLabel}
        </button>
      )}
    </div>
  );
}
