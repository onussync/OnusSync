import { StyleSheet, Text, View } from 'react-native';
import type { TypingIndicatorProps } from '../types';

export function DefaultTypingIndicator({ visible, theme, strings }: TypingIndicatorProps) {
  if (!visible) return null;

  return (
    <View style={[styles.container, { paddingVertical: theme.spacing.xs }]}>
      <Text
        style={{
          color: theme.colors.textSecondary,
          fontSize: theme.typography.fontSizeSm,
          fontFamily: theme.typography.fontFamily,
          fontStyle: 'italic',
        }}
      >
        {strings.typingIndicator}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'flex-start' },
});
