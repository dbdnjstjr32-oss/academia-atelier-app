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
import { auth, db } from './firebase';
import { signInWithToss as tossSignIn, detectTossEnvironment } from './tossAuth';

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
    err => console.error('[data.js] posts listener error:', err)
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
    err => console.error('[data.js] user profile listener error:', err)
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
  notify();
});

async function createProfileIfMissing(uid, email) {
  const ref = doc(db, 'users', uid);
  const existing = await getDoc(ref);
  if (existing.exists()) return;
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
}

// Compliant AppsInToss login path (the only production path). Signs in via
// Toss, then guarantees a profile document exists for the resulting uid.
//
// This deliberately has NO fallback. An earlier version caught every failure
// and signed the user into one shared hardcoded account, which meant every
// user ended up on the same uid - same profile, same nickname, same post
// author - and shipped that account's password in the web bundle. Failures
// must propagate so the caller can show them; a failed login is not a login.
async function signInWithToss() {
  await tossSignIn();
  const user = auth.currentUser;
  if (user) await createProfileIfMissing(user.uid, user.email);
  return user;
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
  await firebaseSignOut(auth);
}

async function addPost(content, tags, category = 'daily') {
  if (!authUser || !userProfile) return;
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
}

async function reactToPost(postId, emoji) {
  if (!authUser || !REACTION_KEYS.includes(emoji)) return;
  const postRef = doc(db, 'posts', postId);
  const markRef = doc(db, 'posts', postId, 'reactionMarks', authUser.uid);
  await runTransaction(db, async tx => {
    const [postSnap, markSnap] = await Promise.all([tx.get(postRef), tx.get(markRef)]);
    if (!postSnap.exists()) return;
    const mark = markSnap.exists()
      ? markSnap.data()
      : { '👑': false, '🏺': false, '🧪': false, '🕯️': false };
    const alreadyActive = !!mark[emoji];
    const currentCount = postSnap.data().reactions[emoji] || 0;
    const nextCount = alreadyActive ? Math.max(0, currentCount - 1) : currentCount + 1;
    tx.set(markRef, { ...mark, [emoji]: !alreadyActive });
    tx.update(postRef, { [`reactions.${emoji}`]: nextCount });
  });
}

async function addComment(postId, content) {
  if (!authUser || !userProfile) return;
  const postRef = doc(db, 'posts', postId);
  const commentRef = doc(collection(db, 'posts', postId, 'comments'));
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
}

async function updateCurrentUser(updates) {
  if (!authUser) return;
  await updateDoc(doc(db, 'users', authUser.uid), updates);
}

async function randomizeNickname() {
  if (!authUser) return;
  const { nickname } = getRandomNickname();
  await updateDoc(doc(db, 'users', authUser.uid), { nickname });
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
    isObserverMode = true;
    startPostsListening();
    notify();
  },

  exitObserver() {
    isObserverMode = false;
    if (!authUser) {
      stopListening();
    }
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
        err => console.error('[data.js] comments listener error:', err)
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
