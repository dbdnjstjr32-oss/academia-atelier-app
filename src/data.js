import { useState, useEffect } from 'react';
import {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  getDoc,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
  runTransaction,
  increment,
} from 'firebase/firestore';
import {
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { auth, db } from './firebase';
import { signInWithToss as tossSignIn, detectTossEnvironment } from './tossAuth';
import { identify, track, captureError } from './telemetry';
import { EVENTS } from './telemetry/events';

const REACTION_KEYS = ['👑', '🏺', '🧪', '🕯️'];

const prefixes = ['낙방한', '유급한', '낙제생', '탈락한', '유배당한', '독배마신'];
const suffixes = ['소크라테스', '플라톤', '아리스토텔레스', '피타고라스', '유클리드', '디오게네스'];

function getRandomNickname() {
  const p = prefixes[Math.floor(Math.random() * prefixes.length)];
  const s = suffixes[Math.floor(Math.random() * suffixes.length)];
  return { nickname: `${p} ${s}`, avatar: s[0] };
}

// Firestore Timestamps -> the same kind of short Korean relative strings the
// screens were already written to display directly (e.g. post.createdAt).
function formatRelativeTime(ts) {
  if (!ts) return '방금 전'; // optimistic local write, server value not back yet
  const date = ts.toDate ? ts.toDate() : new Date(ts);
  const diffMin = Math.floor((Date.now() - date.getTime()) / 60000);
  if (diffMin < 1) return '방금 전';
  if (diffMin < 60) return `${diffMin}분 전`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}시간 전`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return '어제';
  return `${diffDay}일 전`;
}

function formatJoinedDate(ts) {
  if (!ts) return '아카데미아 방문 중';
  const date = ts.toDate ? ts.toDate() : new Date(ts);
  const days = Math.max(1, Math.floor((Date.now() - date.getTime()) / 86400000) + 1);
  return `아카데미아 ${days}일차 가입`;
}

// ---------------------------------------------------------------
// Internal state - populated by Firestore/Auth listeners, read
// synchronously by the store.get*() methods below.
// ---------------------------------------------------------------
let authUser = null;
let authResolved = false;
let userProfile = null;
let isObserverMode = false;
let posts = [];
let commentsCache = {};
const commentsUnsubscribes = {};
let postsUnsubscribe = null;
let userDocUnsubscribe = null;

const listeners = new Set();
function notify() {
  listeners.forEach(l => l());
}

// ---------------------------------------------------------------
// 목격 루프 (witness loop)
//
// The app's promise is that a posted failure gets witnessed - but an author
// previously had no way to learn anyone had reacted or commented, so the loop
// never closed and there was no reason to come back.
//
// This is deliberately PULL-based rather than writing notification documents:
// every post is already streamed to the client and carries its own reaction
// totals and commentCount, so "what's new for me" is just a diff against the
// last totals this device saw. That means no extra Firestore writes, no new
// security rules, and no way for one user to push anything into another's
// feed. The trade-off is that it's per-device and can't name who reacted -
// both fine here, since the museum is anonymous by design anyway.
// ---------------------------------------------------------------
const WITNESS_SEEN_KEY = 'academia:witnessSeen:v1';

// { [postId]: { r: <reaction total>, c: <commentCount> } } as of the last time
// the author looked. Mirrored in memory so store getters stay synchronous.
let witnessSeen = {};

function totalReactions(post) {
  if (!post || !post.reactions) return 0;
  return REACTION_KEYS.reduce((sum, key) => sum + (post.reactions[key] || 0), 0);
}

function myPosts() {
  if (!authUser) return [];
  return posts.filter(p => p.authorUid === authUser.uid);
}

async function loadWitnessSeen() {
  try {
    const raw = await AsyncStorage.getItem(WITNESS_SEEN_KEY);
    if (raw) witnessSeen = JSON.parse(raw) || {};
  } catch {
    witnessSeen = {}; // unreadable/corrupt cache just means "nothing seen yet"
  }
  notify();
}
loadWitnessSeen();

async function persistWitnessSeen() {
  try {
    await AsyncStorage.setItem(WITNESS_SEEN_KEY, JSON.stringify(witnessSeen));
  } catch (err) {
    // Losing the snapshot only re-shows a badge later; never block the UI.
    console.warn('[data.js] witness snapshot save failed:', err);
    captureError(err, { where: 'data.witness-snapshot-save' });
  }
}

function stopListening() {
  if (postsUnsubscribe) postsUnsubscribe();
  if (userDocUnsubscribe) userDocUnsubscribe();
  postsUnsubscribe = null;
  userDocUnsubscribe = null;
  Object.values(commentsUnsubscribes).forEach(unsub => unsub());
  Object.keys(commentsUnsubscribes).forEach(key => delete commentsUnsubscribes[key]);
  posts = [];
  commentsCache = {};
  userProfile = null;
}

function startPostsListening() {
  if (postsUnsubscribe) return;
  const postsQuery = query(collection(db, 'posts'), orderBy('createdAt', 'desc'));
  postsUnsubscribe = onSnapshot(
    postsQuery,
    snapshot => {
      posts = snapshot.docs.map(d => {
        const data = d.data();
        return { ...data, id: d.id, createdAt: formatRelativeTime(data.createdAt) };
      });
      notify();
    },
    err => {
      console.error('[data.js] posts listener error:', err);
      captureError(err, { where: 'data.posts-listener', code: err && err.code });
    }
  );
}

function startListening(uid) {
  startPostsListening();

  if (userDocUnsubscribe) userDocUnsubscribe();
  userDocUnsubscribe = onSnapshot(
    doc(db, 'users', uid),
    snap => {
      userProfile = snap.exists() ? snap.data() : null;
      notify();
    },
    err => {
      console.error('[data.js] user profile listener error:', err);
      captureError(err, { where: 'data.user-profile-listener', code: err && err.code });
    }
  );
}

onAuthStateChanged(auth, user => {
  const wasSignedIn = !!authUser;
  authUser = user;
  authResolved = true;
  if (user && !wasSignedIn) {
    startListening(user.uid);
  } else if (!user && wasSignedIn) {
    if (!isObserverMode) {
      stopListening();
    }
  }
  // The uid is Firebase's `anon_<hmac>`, derived from the Toss anonymous key -
  // it identifies a returning device/account without carrying any personal
  // detail, which is exactly what retention numbers need and no more.
  identify(user ? user.uid : null);
  notify();
});

// Returns true when it actually created the profile, which is the only reliable
// "this is a first-ever entry" signal the client has - Toss hands back the same
// anonymous key on every later visit.
async function createProfileIfMissing(uid, email) {
  const ref = doc(db, 'users', uid);
  const existing = await getDoc(ref);
  if (existing.exists()) return false;
  const { nickname, avatar } = getRandomNickname();
  // Toss-login users have no Firebase email (custom token) and Toss may return
  // a null email, so this can legitimately be '' - the users rule allows it.
  await setDoc(ref, {
    email: email || '',
    nickname,
    avatar,
    bio: '',
    gemsFound: 0,
    createdAt: serverTimestamp(),
  });
  return true;
}

// Compliant AppsInToss login path (the only production path). Signs in via
// Toss, then guarantees a profile document exists for the resulting uid.
//
// This deliberately has NO fallback. An earlier version caught every failure
// and signed the user into one shared hardcoded account, which meant every
// user ended up on the same uid - same profile, same nickname, same post
// author - and shipped that account's password in the web bundle. Failures
// must propagate so the caller can show them; a failed login is not a login.
// The login funnel is instrumented here rather than in AuthScreen so every
// entry point reports the same three events, and so a failure is recorded with
// the machine-readable code tossAuth.js attaches (toss/sdk-outdated,
// toss/invalid-category, functions/*, ...) - which is the whole point: a spike
// in one code is a specific, fixable problem.
async function signInWithToss() {
  track(EVENTS.LOGIN_STARTED, { method: 'toss_anon_key' });
  try {
    await tossSignIn();
    const user = auth.currentUser;
    let isNewUser = false;
    if (user) isNewUser = await createProfileIfMissing(user.uid, user.email);
    track(EVENTS.LOGIN_SUCCEEDED, { method: 'toss_anon_key', is_new_user: isNewUser });
    return user;
  } catch (err) {
    track(EVENTS.LOGIN_FAILED, {
      method: 'toss_anon_key',
      code: (err && err.code) || 'unknown',
    });
    captureError(err, { where: 'data.signInWithToss', code: err && err.code });
    throw err;
  }
}

async function signUp(email, password) {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  await createProfileIfMissing(cred.user.uid, email);
  return cred.user;
}

async function signIn(email, password) {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

async function signOutUser() {
  track(EVENTS.SIGNED_OUT);
  await firebaseSignOut(auth);
}

// The three write paths below all report length/count only - never `content`,
// `tags` or the nickname. See the note at the top of ./telemetry/events.js.
async function addPost(content, tags, category = 'daily') {
  if (!authUser || !userProfile) return;
  try {
    await addDoc(collection(db, 'posts'), {
      category,
      authorUid: authUser.uid,
      authorName: userProfile.nickname,
      authorAvatar: userProfile.avatar,
      content,
      tags,
      createdAt: serverTimestamp(),
      reactions: { '👑': 0, '🏺': 0, '🧪': 0, '🕯️': 0 },
      commentCount: 0,
    });
    await updateDoc(doc(db, 'users', authUser.uid), { gemsFound: increment(1) });
    track(EVENTS.EXHIBIT_CREATED, {
      category,
      tag_count: Array.isArray(tags) ? tags.length : 0,
      content_length: content ? content.length : 0,
    });
  } catch (err) {
    captureError(err, { where: 'data.addPost', code: err && err.code, category });
    throw err;
  }
}

async function reactToPost(postId, emoji) {
  if (!authUser || !REACTION_KEYS.includes(emoji)) return;
  const postRef = doc(db, 'posts', postId);
  const markRef = doc(db, 'posts', postId, 'reactionMarks', authUser.uid);
  try {
    // The transaction body can be retried by Firestore, so the outcome is
    // returned and tracked out here - tracking inside would double-count.
    const activated = await runTransaction(db, async tx => {
      const [postSnap, markSnap] = await Promise.all([tx.get(postRef), tx.get(markRef)]);
      if (!postSnap.exists()) return null;
      const mark = markSnap.exists()
        ? markSnap.data()
        : { '👑': false, '🏺': false, '🧪': false, '🕯️': false };
      const alreadyActive = !!mark[emoji];
      const currentCount = postSnap.data().reactions[emoji] || 0;
      const nextCount = alreadyActive ? Math.max(0, currentCount - 1) : currentCount + 1;
      tx.set(markRef, { ...mark, [emoji]: !alreadyActive });
      tx.update(postRef, { [`reactions.${emoji}`]: nextCount });
      return !alreadyActive;
    });
    if (activated !== null) {
      track(EVENTS.EXHIBIT_REACTED, {
        emoji,
        activated,
        is_own_exhibit: (store.getPost(postId) || {}).authorUid === authUser.uid,
      });
    }
  } catch (err) {
    captureError(err, { where: 'data.reactToPost', code: err && err.code, emoji });
    throw err;
  }
}

async function addComment(postId, content) {
  if (!authUser || !userProfile) return;
  const postRef = doc(db, 'posts', postId);
  const commentRef = doc(collection(db, 'posts', postId, 'comments'));
  try {
    await runTransaction(db, async tx => {
      const postSnap = await tx.get(postRef);
      if (!postSnap.exists()) return;
      tx.set(commentRef, {
        authorUid: authUser.uid,
        authorName: userProfile.nickname,
        authorAvatar: userProfile.avatar,
        content,
        createdAt: serverTimestamp(),
      });
      tx.update(postRef, { commentCount: increment(1) });
    });
    track(EVENTS.COMMENT_CREATED, {
      content_length: content ? content.length : 0,
      is_own_exhibit: (store.getPost(postId) || {}).authorUid === authUser.uid,
    });
  } catch (err) {
    captureError(err, { where: 'data.addComment', code: err && err.code });
    throw err;
  }
}

async function updateCurrentUser(updates) {
  if (!authUser) return;
  await updateDoc(doc(db, 'users', authUser.uid), updates);
  // Field names only - a bio's text never leaves the device for Amplitude.
  track(EVENTS.PROFILE_UPDATED, { fields: Object.keys(updates).sort().join(',') });
}

async function randomizeNickname() {
  if (!authUser) return;
  const { nickname } = getRandomNickname();
  await updateDoc(doc(db, 'users', authUser.uid), { nickname });
  track(EVENTS.NICKNAME_RANDOMIZED);
}

export const store = {
  isHydrated() {
    return authResolved;
  },

  isSignedIn() {
    return !!authUser;
  },

  isObserver() {
    return isObserverMode && !authUser;
  },

  enterAsObserver() {
    const wasObserver = isObserverMode;
    isObserverMode = true;
    startPostsListening();
    if (!wasObserver) track(EVENTS.OBSERVER_ENTERED);
    notify();
  },

  exitObserver() {
    const wasObserver = isObserverMode;
    isObserverMode = false;
    if (!authUser) {
      stopListening();
    }
    // The interesting number is how many observers convert, so this only fires
    // for a real observer leaving - not for the no-op calls the guards make.
    if (wasObserver) track(EVENTS.OBSERVER_EXITED, { signed_in: !!authUser });
    notify();
  },

  getCurrentUser() {
    if (isObserverMode && !authUser) {
      return {
        uid: 'observer',
        name: '익명 관찰자',
        avatar: '👁️',
        bio: '아카데미아 자유 관람 중 (읽기 전용)',
        gemsFound: 0,
        joinedDate: '관찰자 모드',
      };
    }
    if (!authUser || !userProfile) {
      return { uid: authUser?.uid ?? null, name: '', avatar: '', bio: '', gemsFound: 0, joinedDate: '' };
    }
    return {
      uid: authUser.uid,
      name: userProfile.nickname,
      avatar: userProfile.avatar,
      bio: userProfile.bio,
      gemsFound: userProfile.gemsFound,
      joinedDate: formatJoinedDate(userProfile.createdAt),
    };
  },

  // Returns only what Firestore actually holds. There used to be a fallback to
  // a hardcoded DEFAULT_MUSEUM_POSTS array here, from back when observers
  // couldn't read `posts` at all - but those exhibits don't exist server-side,
  // so reacting or commenting on one hit a transaction that found no document
  // and silently did nothing. It also made the "전시실이 텅 비었습니다" empty
  // state unreachable. Observers can read `posts` directly now, so an empty
  // museum must read as empty rather than as someone else's fiction.
  getPosts(category) {
    return category ? posts.filter(p => p.category === category) : [...posts];
  },

  /**
   * What has happened to this author's exhibits since they last looked.
   * Observers and signed-out visitors have nothing of their own, so they get
   * an empty summary and no badge anywhere.
   *
   * `byPost` is keyed by post id so a list row can show its own delta without
   * re-scanning; `reactions`/`comments` are the roll-up for the hub card.
   */
  getWitnessSummary() {
    const empty = { reactions: 0, comments: 0, exhibits: 0, byPost: {} };
    if (!authUser) return empty;

    const byPost = {};
    let reactions = 0;
    let comments = 0;
    let exhibits = 0;

    for (const post of myPosts()) {
      const seen = witnessSeen[post.id];
      // A post with no snapshot yet is treated as seen-at-zero, which is also
      // its true starting state, so the author's own new post never counts as
      // a witness event.
      const newReactions = Math.max(0, totalReactions(post) - (seen ? seen.r : 0));
      const newComments = Math.max(0, (post.commentCount || 0) - (seen ? seen.c : 0));
      if (newReactions === 0 && newComments === 0) continue;

      byPost[post.id] = { reactions: newReactions, comments: newComments };
      reactions += newReactions;
      comments += newComments;
      exhibits += 1;
    }

    return { reactions, comments, exhibits, byPost };
  },

  /**
   * Snapshot the author's exhibits as "seen", clearing the badges. Called when
   * they actually look at their own collection - not on app open, so a visit
   * that never reaches the collection doesn't silently swallow the signal.
   */
  markWitnessSeen() {
    if (!authUser) return;
    const mine = myPosts();
    // The posts snapshot arrives asynchronously, so this can fire before the
    // author's exhibits have loaded. Writing an empty snapshot then would
    // discard the record and make every past reaction look new again on the
    // next open, so treat "nothing loaded" as "nothing to acknowledge".
    if (mine.length === 0) return;

    // store.* rather than this.* so a destructured `markWitnessSeen` still works.
    const summary = store.getWitnessSummary();
    if (summary.exhibits > 0) {
      track(EVENTS.WITNESS_SEEN, {
        reactions: summary.reactions,
        comments: summary.comments,
        exhibits: summary.exhibits,
      });
    }

    const next = {};
    // Rebuild from scratch rather than merging so deleted posts don't pile up
    // in storage forever.
    for (const post of mine) {
      next[post.id] = { r: totalReactions(post), c: post.commentCount || 0 };
    }
    witnessSeen = next;
    persistWitnessSeen();
    notify();
  },

  getPost(id) {
    return posts.find(p => p.id === id);
  },

  getComments(postId) {
    if ((authUser || isObserverMode) && !commentsUnsubscribes[postId]) {
      const commentsQuery = query(
        collection(db, 'posts', postId, 'comments'),
        orderBy('createdAt', 'asc')
      );
      commentsUnsubscribes[postId] = onSnapshot(
        commentsQuery,
        snapshot => {
          commentsCache = {
            ...commentsCache,
            [postId]: snapshot.docs.map(d => {
              const data = d.data();
              return {
                id: d.id,
                authorName: data.authorName,
                avatar: data.authorAvatar,
                content: data.content,
                time: formatRelativeTime(data.createdAt),
              };
            }),
          };
          notify();
        },
        err => {
          console.error('[data.js] comments listener error:', err);
          captureError(err, { where: 'data.comments-listener', code: err && err.code });
        }
      );
    }
    if (commentsCache[postId]) return [...commentsCache[postId]];
    // Empty until the listener above delivers its first snapshot. (Previously
    // fell back to hardcoded sample comments keyed by the fake post ids.)
    return [];
  },

  addPost,
  reactToPost,
  addComment,
  updateCurrentUser,
  randomizeNickname,
  signInWithToss,
  detectTossEnvironment,
  // Email/password kept as a DEV-ONLY fallback for browser/local testing. In
  // the real Toss WebView the AuthScreen only exposes Toss login, so these
  // never render there (AppsInToss policy allows Toss login only).
  signUp,
  signIn,
  signOut: signOutUser,

  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  notify,
};

export function useStoreState(selector) {
  const [state, setState] = useState(selector);

  useEffect(() => {
    const unsubscribe = store.subscribe(() => {
      setState(selector());
    });
    return unsubscribe;
  }, [selector]);

  return state;
}

// True once Firebase Auth has resolved its first signed-in/signed-out check.
export function useHydrated() {
  return useStoreState(() => store.isHydrated());
}
