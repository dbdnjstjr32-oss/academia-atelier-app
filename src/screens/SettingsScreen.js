import React, { useCallback } from 'react';
import { StyleSheet, View, Text, TouchableOpacity, StatusBar, Alert, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import ScreenContainer from '../components/ScreenContainer';
import * as Haptics from 'expo-haptics';
import { useStoreState, store } from '../data';
import { colors, fonts } from '../theme';
import appJson from '../../app.json';

// react-native-web's Alert.alert doesn't render anything for the
// title/message/buttons form, so multi-button confirmations need a web
// fallback - window.confirm() is the simplest equivalent there.
function confirmAction(title, message, confirmLabel, onConfirm) {
  if (Platform.OS === 'web') {
    if (window.confirm(`${title}\n\n${message}`)) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: '취소', style: 'cancel' },
    { text: confirmLabel, style: 'destructive', onPress: onConfirm },
  ]);
}

const SettingsRow = ({ label, value, onPress, danger }) => (
  <TouchableOpacity
    style={styles.row}
    activeOpacity={0.7}
    onPress={() => {
      Haptics.selectionAsync().catch(() => {});
      onPress();
    }}
  >
    <Text style={[styles.rowLabel, danger && styles.rowLabelDanger]}>{label}</Text>
    <View style={styles.rowRight}>
      {value ? <Text style={styles.rowValue}>{value}</Text> : null}
      <Text style={styles.rowArrow}>›</Text>
    </View>
  </TouchableOpacity>
);

// uid = 'anon_<40-char hex>' → '#XXXX XXXX' (앞 8자리, 4자리씩)
function formatUniqueCode(uid) {
  if (!uid || typeof uid !== 'string') return null;
  const hex = uid.startsWith('anon_') ? uid.slice(5) : uid;
  const code = hex.slice(0, 8).toUpperCase();
  if (code.length < 8) return null;
  return `#${code.slice(0, 4)} ${code.slice(4, 8)}`;
}

// No `navigation` prop: every route out of this screen is now the Toss
// navigation bar's back button, handled centrally in App.js.
export default function SettingsScreen() {
  const getCurrentUser = useCallback(() => store.getCurrentUser(), []);
  const currentUser = useStoreState(getCurrentUser);
  const uniqueCode = formatUniqueCode(currentUser.uid);

  const handleRandomizeNickname = () => {
    confirmAction('닉네임 변경', '새로운 익명 닉네임을 받으시겠습니까?', '변경', () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      store.randomizeNickname();
    });
  };

  const handleSignOut = () => {
    confirmAction('로그아웃', '아카데미아에서 로그아웃하시겠습니까?', '로그아웃', () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      store.signOut();
    });
  };

  return (
    <ScreenContainer style={styles.safeArea}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent={true} />

      {/* Back is the Toss navigation bar's job (see App.js) - a second one here
          would sit right under it. Both side slots are now placeholders so the
          title stays centred. */}
      <View style={styles.header}>
        <View style={styles.headerSidePlaceholder} />
        <Text style={styles.headerTitle}>설정</Text>
        <View style={styles.headerSidePlaceholder} />
      </View>

      <View style={styles.content}>
        <Text style={styles.sectionLabel}>계정</Text>
        <View style={styles.card}>
          <SettingsRow label="닉네임 변경" value={currentUser.name} onPress={handleRandomizeNickname} />
          {uniqueCode ? (
            <View style={[styles.row, styles.rowLast]}>
              <Text style={styles.rowLabel}>고유 코드</Text>
              <Text style={styles.uniqueCode}>{uniqueCode}</Text>
            </View>
          ) : null}
        </View>

        <Text style={styles.sectionLabel}>계정 관리</Text>
        <View style={styles.card}>
          <SettingsRow label="로그아웃" onPress={handleSignOut} danger />
        </View>

        <Text style={styles.sectionLabel}>정보</Text>
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>앱 이름</Text>
            <Text style={styles.rowValue}>아카데미아 아틀리에</Text>
          </View>
          <View style={[styles.row, styles.rowLast]}>
            <Text style={styles.rowLabel}>버전</Text>
            <Text style={styles.rowValue}>{appJson.expo.version}</Text>
          </View>
        </View>
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  headerTitle: {
    fontFamily: fonts.title,
    fontSize: 16,
    color: colors.textPrimary,
  },
  headerSidePlaceholder: {
    width: 32,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 24,
  },
  sectionLabel: {
    fontSize: 12.5,
    color: colors.textMuted,
    marginBottom: 8,
    marginTop: 20,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.hairline,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 16,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  rowLast: {
    borderBottomWidth: 0,
  },
  rowLabel: {
    fontSize: 14.5,
    fontFamily: fonts.title,
    color: colors.textPrimary,
  },
  rowLabelDanger: {
    color: colors.ember,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  rowValue: {
    fontSize: 13,
    color: colors.textMuted,
    flexShrink: 1,
    textAlign: 'right',
  },
  rowArrow: {
    fontSize: 16,
    color: colors.textMuted,
  },
  uniqueCode: {
    fontSize: 13,
    fontFamily: fonts.title,
    color: colors.gold,
    letterSpacing: 1.5,
  },
});

