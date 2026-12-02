import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { MessageBubbleProps } from '../types';

export function DefaultMessageBubble({ message, onRetry, theme, strings }: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const isOperator = message.role === 'operator';
  const isSystem = message.role === 'system';

  if (isSystem) {
    return (
      <View
        style={[
          styles.systemContainer,
          {
            backgroundColor: theme.colors.systemBubble,
            borderRadius: theme.radii.sm,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.xs,
            marginVertical: theme.spacing.xs,
          },
        ]}
      >
        <Text
          style={{
            color: theme.colors.systemText,
            fontSize: theme.typography.fontSizeSm,
            fontFamily: theme.typography.fontFamily,
            textAlign: 'center',
          }}
        >
          {message.content}
        </Text>
      </View>
    );
  }

  const bubbleBg = isUser
    ? theme.colors.userBubble
    : isOperator
      ? theme.colors.operatorBubble
      : theme.colors.assistantBubble;
  const textColor = isUser
    ? theme.colors.userText
    : isOperator
      ? theme.colors.operatorText
      : theme.colors.assistantText;
  const customBubbleStyle = isUser
    ? theme.styles?.userBubble
    : isOperator
      ? theme.styles?.operatorBubble
      : theme.styles?.assistantBubble;
  const customTextStyle = isUser
    ? theme.styles?.userText
    : isOperator
      ? theme.styles?.operatorText
      : theme.styles?.assistantText;

  return (
    <View
      style={[
        styles.wrapper,
        { alignItems: isUser ? 'flex-end' : 'flex-start', marginVertical: theme.spacing.xs },
      ]}
    >
      {!isUser ? (
        <Text
          style={{
            color: theme.colors.textSecondary,
            fontSize: theme.typography.fontSizeSm,
            fontFamily: theme.typography.fontFamily,
            marginBottom: 2,
          }}
        >
          {isOperator ? strings.roleOperator : strings.roleAssistant}
        </Text>
      ) : null}

      <View
        style={[
          styles.bubble,
          {
            backgroundColor: bubbleBg,
            borderRadius: theme.radii.md,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
          },
          customBubbleStyle,
        ]}
      >
        <Text
          style={[
            {
              color: textColor,
              fontSize: theme.typography.fontSizeMd,
              lineHeight: theme.typography.lineHeightMd,
              fontFamily: theme.typography.fontFamily,
            },
            customTextStyle,
          ]}
        >
          {message.content}
        </Text>

        {message.citations.length > 0 ? (
          <View style={[styles.citations, { marginTop: theme.spacing.xs }]}>
            {message.citations.map((c) => (
              <Text
                key={c.sourceId}
                style={{
                  color: isUser ? theme.colors.userText : theme.colors.textSecondary,
                  fontSize: theme.typography.fontSizeSm,
                  fontFamily: theme.typography.fontFamily,
                }}
              >
                • {c.title}
              </Text>
            ))}
          </View>
        ) : null}
      </View>

      {message.status === 'sending' ? (
        <Text style={{ color: theme.colors.textSecondary, fontSize: theme.typography.fontSizeSm, marginTop: 2 }}>
          {strings.sendingLabel}
        </Text>
      ) : null}

      {message.status === 'failed' ? (
        <Pressable onPress={() => onRetry(message.localId)} accessibilityRole="button">
          <Text
            style={{
              color: theme.colors.error,
              fontSize: theme.typography.fontSizeSm,
              fontWeight: theme.typography.fontWeightSemibold,
              marginTop: 2,
            }}
          >
            {strings.failedRetryLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { width: '100%' },
  bubble: { maxWidth: '84%' },
  systemContainer: { alignSelf: 'center', maxWidth: '90%' },
  citations: { gap: 2 },
});
