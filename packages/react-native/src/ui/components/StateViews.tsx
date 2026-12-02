import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ConnectionBannerProps, EmptyStateProps, ErrorStateProps, LoadingStateProps } from '../types';

export function DefaultLoadingState({ message, theme }: LoadingStateProps) {
  return (
    <View style={[styles.centered, { padding: theme.spacing.lg }]}>
      <ActivityIndicator size="small" color={theme.colors.primary} />
      <Text
        style={{
          marginTop: theme.spacing.sm,
          color: theme.colors.textSecondary,
          fontSize: theme.typography.fontSizeMd,
          fontFamily: theme.typography.fontFamily,
        }}
      >
        {message}
      </Text>
    </View>
  );
}

export function DefaultEmptyState({ title, subtitle, suggestedQuestions, onSelectQuestion, theme }: EmptyStateProps) {
  return (
    <View style={[styles.centered, { padding: theme.spacing.lg }]}>
      <Text
        style={{
          color: theme.colors.textPrimary,
          fontSize: theme.typography.fontSizeLg,
          fontWeight: theme.typography.fontWeightSemibold,
          fontFamily: theme.typography.fontFamily,
          textAlign: 'center',
        }}
      >
        {title}
      </Text>
      <Text
        style={{
          marginTop: theme.spacing.xs,
          color: theme.colors.textSecondary,
          fontSize: theme.typography.fontSizeMd,
          fontFamily: theme.typography.fontFamily,
          textAlign: 'center',
        }}
      >
        {subtitle}
      </Text>
      {suggestedQuestions && suggestedQuestions.length > 0 && onSelectQuestion ? (
        <View style={[styles.suggestions, { marginTop: theme.spacing.md }]}>
          {suggestedQuestions.map((question) => (
            <Pressable
              key={question}
              onPress={() => onSelectQuestion(question)}
              accessibilityRole="button"
              style={[
                styles.suggestionChip,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.primary,
                  borderRadius: theme.radii.pill,
                  paddingHorizontal: theme.spacing.md,
                  paddingVertical: theme.spacing.xs,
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
                {question}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function DefaultErrorState({ error, onRetry, onDismiss, theme, strings }: ErrorStateProps) {
  return (
    <View
      accessibilityRole="alert"
      style={[
        styles.errorBanner,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.error,
          borderRadius: theme.radii.md,
          marginHorizontal: theme.spacing.md,
          marginVertical: theme.spacing.xs,
          padding: theme.spacing.sm,
        },
      ]}
    >
      <Text
        style={{
          flex: 1,
          color: theme.colors.error,
          fontSize: theme.typography.fontSizeSm,
          fontFamily: theme.typography.fontFamily,
        }}
      >
        {error.message}
      </Text>
      {onRetry ? (
        <Pressable onPress={onRetry} style={[styles.actionBtn, { marginLeft: theme.spacing.sm }]}>
          <Text style={{ color: theme.colors.primary, fontSize: theme.typography.fontSizeSm, fontWeight: theme.typography.fontWeightSemibold }}>
            {strings.retryButton}
          </Text>
        </Pressable>
      ) : null}
      {onDismiss ? (
        <Pressable onPress={onDismiss} style={[styles.actionBtn, { marginLeft: theme.spacing.sm }]}>
          <Text style={{ color: theme.colors.textSecondary, fontSize: theme.typography.fontSizeSm }}>
            {strings.dismissLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function DefaultConnectionBanner({
  status,
  error,
  onRetryInit,
  onResetDevice,
  onDismissError,
  theme,
  strings,
}: ConnectionBannerProps) {
  if (status === 'ready' && !error) return null;

  if (status === 'uninitialized' || status === 'initializing') {
    return (
      <View style={[styles.statusBanner, { backgroundColor: theme.colors.surfaceElevated, padding: theme.spacing.sm }]}>
        <ActivityIndicator size="small" color={theme.colors.primary} />
        <Text style={{ marginLeft: theme.spacing.sm, color: theme.colors.textSecondary, fontSize: theme.typography.fontSizeSm }}>
          {strings.statusConnecting}
        </Text>
      </View>
    );
  }

  if (status === 'revoked') {
    return (
      <View style={[styles.statusBanner, { backgroundColor: theme.colors.banner, padding: theme.spacing.sm }]}>
        <Text style={{ flex: 1, color: theme.colors.bannerText, fontSize: theme.typography.fontSizeSm }}>
          {error?.message ?? strings.statusRevoked}
        </Text>
        <Pressable
          onPress={onResetDevice}
          style={[styles.pillButton, { backgroundColor: theme.colors.primary, borderRadius: theme.radii.sm }]}
        >
          <Text style={{ color: theme.colors.onPrimary, fontSize: theme.typography.fontSizeSm, fontWeight: theme.typography.fontWeightSemibold }}>
            {strings.resetDeviceButton}
          </Text>
        </Pressable>
      </View>
    );
  }

  if (status === 'unavailable' || status === 'error') {
    const fallback = status === 'unavailable' ? strings.statusUnavailable : strings.statusError;
    return (
      <View style={[styles.statusBanner, { backgroundColor: theme.colors.banner, padding: theme.spacing.sm }]}>
        <Text style={{ flex: 1, color: theme.colors.bannerText, fontSize: theme.typography.fontSizeSm }}>
          {error?.message ?? fallback}
        </Text>
        <Pressable
          onPress={onRetryInit}
          style={[styles.pillButton, { backgroundColor: theme.colors.primary, borderRadius: theme.radii.sm }]}
        >
          <Text style={{ color: theme.colors.onPrimary, fontSize: theme.typography.fontSizeSm, fontWeight: theme.typography.fontWeightSemibold }}>
            {strings.retryButton}
          </Text>
        </Pressable>
      </View>
    );
  }

  if (error) {
    return <DefaultErrorState error={error} onDismiss={onDismissError} theme={theme} strings={strings} />;
  }

  return null;
}

const styles = StyleSheet.create({
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  suggestions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  suggestionChip: { borderWidth: 1 },
  errorBanner: { flexDirection: 'row', alignItems: 'center', borderWidth: 1 },
  statusBanner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  actionBtn: { paddingVertical: 4, paddingHorizontal: 6 },
  pillButton: { paddingVertical: 6, paddingHorizontal: 10, marginLeft: 8 },
});
