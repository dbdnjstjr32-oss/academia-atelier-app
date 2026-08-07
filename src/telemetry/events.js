/**
 * The whole event taxonomy, in one place.
 *
 * Rules that keep the Amplitude data usable:
 * - snake_case, object_verb-past ('exhibit_created', not 'createExhibit').
 * - Properties are counts/enums only. Never post bodies, comment text, bios or
 *   nicknames - the museum is anonymous by design, and analytics must not be
 *   the one place where what a visitor wrote leaks out.
 */
export const EVENTS = {
  APP_OPENED: 'app_opened',
  SCREEN_VIEWED: 'screen_viewed',

  // 입장 퍼널
  LOGIN_STARTED: 'login_started',
  LOGIN_SUCCEEDED: 'login_succeeded',
  LOGIN_FAILED: 'login_failed',
  SIGNED_OUT: 'signed_out',

  // 관찰자 모드
  OBSERVER_ENTERED: 'observer_entered',
  OBSERVER_EXITED: 'observer_exited',
  OBSERVER_BLOCKED: 'observer_blocked',

  // 전시 활동
  EXHIBIT_CREATED: 'exhibit_created',
  EXHIBIT_REACTED: 'exhibit_reacted',
  COMMENT_CREATED: 'comment_created',

  // 목격 루프
  WITNESS_SEEN: 'witness_seen',

  // 프로필
  NICKNAME_RANDOMIZED: 'nickname_randomized',
  PROFILE_UPDATED: 'profile_updated',
};
