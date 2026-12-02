import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { ComposerProps } from '../types';

export function DefaultComposer({
  value,
  onChangeText,
  onSend,
  disabled,
  isSending,
  isClosed,
  placeholder,
  theme,
  strings,
}: ComposerProps) {
  const canSend = !disabled && !isSending && !isClosed && value.trim().length > 0;

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.surface,
          borderTopColor: theme.colors.border,
          paddingHorizontal: theme.spacing.md,
          paddingVertical: theme.spacing.sm,
        },
        theme.styles?.composer,
      ]}
    >
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.textSecondary}
        accessibilityLabel={placeholder}
        editable={!isClosed && !disabled}
        multiline
        style={[
          styles.input,
          {
            backgroundColor: theme.colors.background,
            borderColor: theme.colors.border,
            borderRadius: theme.radii.md,
            color: theme.colors.textPrimary,
            fontSize: theme.typography.fontSizeMd,
            fontFamily: theme.typography.fontFamily,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
          },
          theme.styles?.composerInput,
        ]}
      />
      <Pressable
        onPress={onSend}
        disabled={!canSend}
        accessibilityRole="button"
        accessibilityLabel={strings.sendLabel}
        accessibilityState={{ disabled: !canSend }}
        style={[
          styles.sendBtn,
          {
            backgroundColor: theme.colors.primary,
            borderRadius: theme.radii.md,
            marginLeft: theme.spacing.sm,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
            opacity: canSend ? 1 : 0.45,
          },
        ]}
      >
        <Text
          style={{
            color: theme.colors.onPrimary,
            fontSize: theme.typography.fontSizeMd,
            fontWeight: theme.typography.fontWeightSemibold,
            fontFamily: theme.typography.fontFamily,
          }}
        >
          {strings.sendLabel}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flexDirection: 'row', alignItems: 'flex-end', borderTopWidth: 1 },
  input: { flex: 1, borderWidth: 1, maxHeight: 110 },
  sendBtn: { justifyContent: 'center', alignItems: 'center' },
});
