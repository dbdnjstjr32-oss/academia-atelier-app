import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { colors, fonts, spacing, radius } from '../theme';
import { captureError } from './index';

/**
 * Catches render-phase crashes, reports them to Sentry, and shows a recoverable
 * screen instead of the blank white WebView a React error otherwise leaves
 * behind - which inside the Toss app looks like the mini-app is simply broken.
 *
 * Written by hand rather than using Sentry.ErrorBoundary because that would
 * mean a static `import '@sentry/react'`, and the native build must never
 * evaluate the browser SDK (see ./index.js).
 */
export class TelemetryErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    captureError(error, {
      where: 'react-render',
      componentStack: info && info.componentStack,
    });
  }

  handleRetry = () => {
    this.setState({ hasError: false });
  };

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <View style={styles.root}>
        <Text style={styles.title}>전시실에 문제가 생겼습니다</Text>
        <Text style={styles.body}>
          잠시 후 다시 시도해 주세요.{'\n'}
          문제는 이미 관리자에게 전달되었습니다.
        </Text>
        <Pressable style={styles.button} onPress={this.handleRetry}>
          <Text style={styles.buttonLabel}>다시 시도</Text>
        </Pressable>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  title: {
    fontFamily: fonts.title,
    fontSize: 18,
    color: colors.textPrimary,
    marginBottom: spacing.md,
    textAlign: 'center',
  },
  body: {
    fontFamily: fonts.bodySerif,
    fontSize: 14,
    lineHeight: 22,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.xl,
  },
  button: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xl,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.gold,
  },
  buttonLabel: {
    fontFamily: fonts.plaque,
    fontSize: 14,
    color: colors.goldBright,
  },
});
