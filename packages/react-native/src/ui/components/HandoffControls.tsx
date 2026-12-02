import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { HandoffControlsProps } from '../types';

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
  if (!conversation || mode === 'closed') return null;

  if (conversation.status === 'active') {
    return (
      <View
        style={[
          styles.bar,
          {
            backgroundColor: theme.colors.surface,
            borderTopColor: theme.colors.border,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.xs,
          },
        ]}
      >
        <Pressable
          onPress={onRequestHuman}
          disabled={isSending}
          accessibilityRole="button"
          style={[
            styles.btn,
            {
              borderColor: theme.colors.secondary,
              borderRadius: theme.radii.sm,
              opacity: isSending ? 0.5 : 1,
            },
          ]}
        >
          <Text
            style={{
              color: theme.colors.secondary,
              fontSize: theme.typography.fontSizeSm,
              fontWeight: theme.typography.fontWeightSemibold,
              fontFamily: theme.typography.fontFamily,
            }}
          >
            {strings.talkToHumanLabel}
          </Text>
        </Pressable>
      </View>
    );
  }

  const isPending = conversation.status === 'pending_human';
  const canReturnToAi = isPending && !returnToAiBlocked;
  const notice = returnToAiBlocked
    ? strings.handoffAcceptedNotice
    : isPending
      ? strings.handoffPendingNotice
      : strings.handoffActiveNotice;

  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: theme.colors.surfaceElevated,
          borderTopColor: theme.colors.border,
          paddingHorizontal: theme.spacing.md,
          paddingVertical: theme.spacing.xs,
        },
      ]}
    >
      <Text
        style={{
          flex: 1,
          color: theme.colors.textSecondary,
          fontSize: theme.typography.fontSizeSm,
          fontFamily: theme.typography.fontFamily,
        }}
      >
        {notice}
      </Text>
      {canReturnToAi ? (
        <Pressable
          onPress={onReturnToAi}
          disabled={isSending}
          accessibilityRole="button"
          style={[
            styles.btn,
            {
              borderColor: theme.colors.primary,
              borderRadius: theme.radii.sm,
              marginLeft: theme.spacing.sm,
              opacity: isSending ? 0.5 : 1,
            },
          ]}
        >
          <Text
            style={{
              color: theme.colors.primary,
              fontSize: theme.typography.fontSizeSm,
              fontWeight: theme.typography.fontWeightSemibold,
              fontFamily: theme.typography.fontFamily,
            }}
          >
            {strings.returnToAiLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1 },
  btn: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 5 },
});
