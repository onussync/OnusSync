import { isValidElement } from 'react';
import { Image, Pressable, StyleSheet, Text, View, type ImageSourcePropType } from 'react-native';
import type { ChatHeaderProps } from '../types';

function renderLogo(logo: ChatHeaderProps['logo'], radius: number, spacing: number) {
  if (!logo) return null;
  if (isValidElement(logo)) return <View style={{ marginRight: spacing }}>{logo}</View>;
  return (
    <Image
      source={logo as ImageSourcePropType}
      style={[styles.logo, { borderRadius: radius, marginRight: spacing }]}
      accessibilityIgnoresInvertColors
    />
  );
}

export function DefaultChatHeader({
  title,
  subtitle,
  logo,
  showNewChatButton,
  onNewChat,
  onPressHistory,
  theme,
  strings,
}: ChatHeaderProps) {
  return (
    <View
      style={[
        styles.header,
        {
          backgroundColor: theme.colors.surface,
          borderBottomColor: theme.colors.border,
          paddingHorizontal: theme.spacing.md,
          paddingVertical: theme.spacing.sm,
        },
        theme.styles?.header,
      ]}
    >
      <View style={styles.left}>
        {renderLogo(logo, theme.radii.sm, theme.spacing.sm)}
        <View style={styles.titles}>
          <Text
            numberOfLines={1}
            style={[
              {
                color: theme.colors.textPrimary,
                fontSize: theme.typography.fontSizeLg,
                fontWeight: theme.typography.fontWeightSemibold,
                fontFamily: theme.typography.fontFamily,
              },
              theme.styles?.headerTitle,
            ]}
          >
            {title}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              color: theme.colors.textSecondary,
              fontSize: theme.typography.fontSizeSm,
              fontFamily: theme.typography.fontFamily,
            }}
          >
            {subtitle}
          </Text>
        </View>
      </View>

      <View style={styles.actions}>
        {onPressHistory ? (
          <Pressable
            onPress={onPressHistory}
            accessibilityRole="button"
            style={[
              styles.headerBtn,
              {
                borderColor: theme.colors.border,
                borderRadius: theme.radii.sm,
                marginRight: showNewChatButton ? theme.spacing.xs : 0,
              },
            ]}
          >
            <Text style={{ color: theme.colors.textPrimary, fontSize: theme.typography.fontSizeSm, fontFamily: theme.typography.fontFamily }}>
              {strings.historyTitle}
            </Text>
          </Pressable>
        ) : null}
        {showNewChatButton ? (
          <Pressable
            onPress={onNewChat}
            accessibilityRole="button"
            style={[
              styles.headerBtn,
              { borderColor: theme.colors.border, borderRadius: theme.radii.sm },
            ]}
          >
            <Text style={{ color: theme.colors.primary, fontSize: theme.typography.fontSizeSm, fontWeight: theme.typography.fontWeightSemibold, fontFamily: theme.typography.fontFamily }}>
              {strings.newChatLabel}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1 },
  left: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  titles: { flex: 1 },
  logo: { width: 32, height: 32, resizeMode: 'contain' },
  actions: { flexDirection: 'row', alignItems: 'center' },
  headerBtn: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6 },
});
