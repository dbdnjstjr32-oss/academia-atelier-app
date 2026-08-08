import React, { useRef, useEffect } from 'react';
import { StyleSheet, View, Text, TouchableOpacity, Pressable, StatusBar, Animated, Easing } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import { colors, fonts } from '../theme';
import ScreenContainer from '../components/ScreenContainer';
import { FORK_ROAD_PNG_BASE64 } from '../assets/forkRoadBase64';

import { useStoreState, store } from '../data';
import { LOGIN_COPY } from '../tossAuth';

// 갈림길 그림의 원본 비율. 컨테이너를 같은 비율로 잡아야 아래 좌표가 그대로 맞는다.
const ROAD_ASPECT = 768 / 500;
const SIGN_WIDTH = 88;
const SIGN_HEIGHT = 34;

// 흙길 두 갈래 위에 표지판을 얹는 지점(그림 가로/세로 기준 비율).
// y=20% 높이에서 왼쪽 갈래의 중심이 x≈22%, 오른쪽 갈래가 x≈78%를 지난다.
const BRANCHES = {
  maker: { x: '22%', y: '20%', rotate: -8 },
  daily: { x: '78%', y: '20%', rotate: 8 },
};

const Sign = ({ label, icon, rotate, onPress, delay, x, y }) => {
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(anim, {
      toValue: 1,
      duration: 600,
      delay,
      easing: Easing.out(Easing.back(1.4)),
      useNativeDriver: true,
    }).start();
  }, []);

  return (
    <Animated.View
      style={[
        styles.signWrap,
        { left: x, top: y },
        {
          transform: [
            { rotate: `${rotate}deg` },
            {
              scale: anim.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }),
            },
          ],
          opacity: anim,
        },
      ]}
    >
      <TouchableOpacity
        activeOpacity={0.8}
        hitSlop={{ top: 12, bottom: 12, left: 10, right: 10 }}
        onPress={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
          onPress();
        }}
        style={styles.signBoard}
      >
        <Text style={styles.signIcon}>{icon}</Text>
        <Text style={styles.signLabel}>{label}</Text>
      </TouchableOpacity>
    </Animated.View>
  );
};

export default function PathScreen({ navigation }) {
  const isObserver = useStoreState(() => store.isObserver());
  // 숨겨진 통로: 하단 문구를 길게 누르면 학칙이 있는 첫 화면으로 되돌아간다.
  const secretGlow = useRef(new Animated.Value(0)).current;
  const roadAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(roadAnim, {
      toValue: 1,
      duration: 700,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, []);

  const enterSecretGate = () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    Animated.sequence([
      Animated.timing(secretGlow, { toValue: 1, duration: 220, useNativeDriver: false }),
      Animated.timing(secretGlow, { toValue: 0, duration: 220, useNativeDriver: false }),
    ]).start(() => {
      navigation.navigate('Home');
    });
  };

  const footerColor = secretGlow.interpolate({
    inputRange: [0, 1],
    outputRange: [colors.textMuted, colors.goldBright],
  });

  return (
    <ScreenContainer style={styles.safeArea}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent={true} />
      <View style={{ flex: 1 }}>
        <LinearGradient colors={colors.bgGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.gradient}>
          {isObserver && (
            <TouchableOpacity
              style={styles.observerBanner}
              onPress={() => {
                store.exitObserver();
                navigation.navigate('Auth');
              }}
              activeOpacity={0.85}
            >
              <Text style={styles.observerBannerText}>{LOGIN_COPY.observerBanner}</Text>
            </TouchableOpacity>
          )}

          <View style={styles.header}>
            <Text style={styles.title}>어느 길로 향하시겠습니까</Text>
            <Text style={styles.subtitle}>두 갈래 흙길이 아카데미아 깊은 곳으로 이어집니다</Text>
          </View>

          <View style={styles.illustration}>
            <Animated.Image
              source={{ uri: FORK_ROAD_PNG_BASE64 }}
              resizeMode="contain"
              fadeDuration={0}
              style={[
                styles.roadImage,
                {
                  opacity: roadAnim,
                  transform: [
                    { scale: roadAnim.interpolate({ inputRange: [0, 1], outputRange: [1.06, 1] }) },
                  ],
                },
              ]}
            />
            <Sign
              label="메이커"
              icon="🔨"
              {...BRANCHES.maker}
              delay={320}
              onPress={() => navigation.navigate('MakerFeed')}
            />
            <Sign
              label="일상"
              icon="🕊️"
              {...BRANCHES.daily}
              delay={460}
              onPress={() => navigation.navigate('Feed')}
            />
          </View>

          <Pressable
            onLongPress={enterSecretGate}
            delayLongPress={2000}
            style={({ pressed }) => [styles.footerNoteWrap, pressed && styles.footerNotePressed]}
          >
            <Animated.Text style={[styles.footerNote, { color: footerColor }]}>
              선택한 길은 언제든 다시 되돌아올 수 있습니다.
            </Animated.Text>
          </Pressable>
        </LinearGradient>
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  gradient: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  header: {
    alignItems: 'center',
    marginBottom: 8,
  },
  observerBanner: {
    alignSelf: 'center',
    marginBottom: 16,
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 20,
    backgroundColor: 'rgba(197, 168, 128, 0.12)',
    borderWidth: 1,
    borderColor: colors.gold,
  },
  observerBannerText: {
    fontSize: 12,
    fontFamily: fonts.title,
    color: colors.goldBright,
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 22,
    color: colors.textPrimary,
    textAlign: 'center',
    letterSpacing: 0.5,
  },
  subtitle: {
    fontFamily: fonts.bodySerif,
    fontSize: 13.5,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: 10,
    lineHeight: 20,
  },
  illustration: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 420,
    aspectRatio: ROAD_ASPECT,
    marginVertical: 20,
  },
  roadImage: {
    ...StyleSheet.absoluteFillObject,
  },
  signWrap: {
    position: 'absolute',
    // left/top은 그림 기준 비율이고, 표지판의 중심을 그 점에 맞추기 위해 절반만큼 당긴다.
    marginLeft: -SIGN_WIDTH / 2,
    marginTop: -SIGN_HEIGHT / 2,
    width: SIGN_WIDTH,
    height: SIGN_HEIGHT,
  },
  signBoard: {
    width: SIGN_WIDTH,
    height: SIGN_HEIGHT,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 5,
    borderRadius: SIGN_HEIGHT / 2,
    backgroundColor: 'rgba(30, 24, 15, 0.95)',
    borderWidth: 1.5,
    borderColor: colors.gold,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.5,
    shadowRadius: 8,
    elevation: 8,
  },
  signIcon: {
    fontSize: 13,
    lineHeight: 18,
  },
  signLabel: {
    fontFamily: fonts.title,
    fontSize: 13.5,
    lineHeight: 18,
    color: colors.goldBright,
    letterSpacing: 0.3,
  },
  footerNoteWrap: {
    alignSelf: 'center',
    paddingHorizontal: 24,
    paddingVertical: 10,
  },
  footerNotePressed: {
    opacity: 0.6,
  },
  footerNote: {
    fontSize: 11.5,
    color: colors.textMuted,
    textAlign: 'center',
    fontStyle: 'italic',
  },
});
