/**
 * Telemetry facade - Amplitude (product analytics) + Sentry (error monitoring).
 *
 * Everything in the app calls these five functions and nothing else imports a
 * vendor SDK, so swapping Amplitude for something else later is one file.
 *
 * Two constraints shape the implementation:
 *
 * 1. Web only. The production target is the AppsInToss WebView (a web bundle
 *    built by `expo export --platform web`), and both SDKs are browser SDKs.
 *    The native Expo build in this repo must not evaluate them, so they are
 *    pulled in with a dynamic import behind a Platform check - the same pattern
 *    src/tossAuth.js uses for @apps-in-toss/web-framework.
 *
 * 2. Never throw, never block. Analytics failing is not a user-visible problem;
 *    a blocked network request, an ad-blocker, or a missing key must leave the
 *    app behaving exactly as it did before. Every call is fire-and-forget and
 *    every await is wrapped.
 *
 * Calls made before the SDKs finish loading are queued and replayed, so
 * instrumentation does not have to care whether init has resolved yet.
 */
import { Platform } from 'react-native';
import {
  AMPLITUDE_API_KEY,
  SENTRY_DSN,
  ENVIRONMENT,
  RELEASE,
  DEBUG_TELEMETRY,
} from './config';

let amplitude = null;
let sentry = null;
let ready = false;
let initPromise = null;

// Ops recorded before the SDKs are up. Bounded because on native (where init is
// never called) this would otherwise grow for the life of the process.
const MAX_PENDING = 100;
const pending = [];

// Replayed after load so the signed-in user is attached to everything, even if
// auth resolved before the SDKs did.
let identity = null;

const isWeb = Platform.OS === 'web';

function debug(...args) {
  if (DEBUG_TELEMETRY) console.log('[telemetry]', ...args);
}

function enqueue(op) {
  if (pending.length >= MAX_PENDING) return;
  pending.push(op);
}

function resolveEnvironment() {
  if (ENVIRONMENT) return ENVIRONMENT;
  if (typeof location === 'undefined') return 'unknown';
  return /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(location.hostname)
    ? 'development'
    : 'production';
}

async function loadSentry(environment) {
  if (!SENTRY_DSN) return null;
  try {
    const Sentry = await import('@sentry/react');
    Sentry.init({
      dsn: SENTRY_DSN,
      release: RELEASE,
      environment,
      // Errors only. Tracing and Session Replay would burn the free-tier quota
      // and add ~100KB to a bundle that ships over a mobile WebView.
      tracesSampleRate: 0,
      // The uid we attach in identify() is already an opaque `anon_<hmac>`;
      // this keeps Sentry from adding IPs or anything else on top of it.
      sendDefaultPii: false,
      // Firestore listeners and the Toss bridge produce noisy transient
      // failures that are not actionable bugs.
      ignoreErrors: [
        'Network request failed',
        'Failed to fetch',
        'ResizeObserver loop',
      ],
    });
    return Sentry;
  } catch (err) {
    debug('sentry init failed', err);
    return null;
  }
}

async function loadAmplitude(environment) {
  if (!AMPLITUDE_API_KEY) return null;
  try {
    const amp = await import('@amplitude/analytics-browser');
    amp.init(AMPLITUDE_API_KEY, {
      // The Toss WebView is a single-URL SPA behind a bridge: page views and
      // element/form autocapture would only ever record one meaningless URL,
      // and attribution has no referrer to read. Screens are tracked explicitly
      // via trackScreen() instead.
      autocapture: {
        attribution: false,
        pageViews: false,
        sessions: true,
        formInteractions: false,
        fileDownloads: false,
        elementInteractions: false,
      },
      // Cookies can be partitioned or dropped inside an in-app WebView, which
      // would hand every launch a new device id and destroy retention numbers.
      // localStorage survives there.
      identityStorage: 'localStorage',
      // uid is set explicitly in identify(); until then events are attributed
      // to the device id only.
      serverZone: 'US',
    });
    amp.setOptOut(false);
    amp.add({
      name: 'environment-enricher',
      type: 'enrichment',
      setup: async () => undefined,
      execute: async event => {
        event.event_properties = { ...event.event_properties, environment };
        return event;
      },
    });
    return amp;
  } catch (err) {
    debug('amplitude init failed', err);
    return null;
  }
}

/**
 * Boot both SDKs. Safe to call more than once; only the first call does work.
 * Resolves once loading has settled, but nothing needs to await it.
 */
export function initTelemetry() {
  if (initPromise) return initPromise;
  if (!isWeb) {
    // Native build: no browser SDKs, so drop whatever queued up and make every
    // later call a cheap no-op.
    ready = true;
    pending.length = 0;
    initPromise = Promise.resolve();
    return initPromise;
  }

  const environment = resolveEnvironment();

  initPromise = Promise.all([loadSentry(environment), loadAmplitude(environment)])
    .then(([s, a]) => {
      sentry = s;
      amplitude = a;
      ready = true;
      debug('ready', { sentry: !!sentry, amplitude: !!amplitude, environment });
      if (identity) applyIdentity(identity);
      const queued = pending.splice(0, pending.length);
      queued.forEach(op => {
        try {
          op();
        } catch (err) {
          debug('queued op failed', err);
        }
      });
    })
    .catch(err => {
      ready = true;
      pending.length = 0;
      debug('init failed', err);
    });

  return initPromise;
}

function applyIdentity({ uid, properties }) {
  if (amplitude) {
    try {
      amplitude.setUserId(uid || undefined);
      if (properties && Object.keys(properties).length) {
        const ident = new amplitude.Identify();
        Object.entries(properties).forEach(([key, value]) => ident.set(key, value));
        amplitude.identify(ident);
      }
    } catch (err) {
      debug('amplitude identify failed', err);
    }
  }
  if (sentry) {
    try {
      sentry.setUser(uid ? { id: uid } : null);
    } catch (err) {
      debug('sentry setUser failed', err);
    }
  }
}

/**
 * Attach the signed-in user to every subsequent event and error.
 *
 * `uid` is Firebase's `anon_<hmac>` - derived from the Toss anonymous key, not
 * from a name, email or phone number (see src/tossAuth.js). Passing null (sign
 * out / observer mode) detaches it and starts a fresh Amplitude session so the
 * next visitor on the same device is not merged into the previous one.
 */
export function identify(uid, properties = {}) {
  identity = uid ? { uid, properties } : null;
  if (!isWeb) return;
  debug('identify', uid, properties);
  if (!ready) {
    enqueue(() => applyIdentity(identity || { uid: null, properties: {} }));
    return;
  }
  if (uid) {
    applyIdentity(identity);
  } else {
    applyIdentity({ uid: null, properties: {} });
    try {
      if (amplitude) amplitude.reset();
    } catch (err) {
      debug('amplitude reset failed', err);
    }
  }
}

/**
 * Record a product event. `name` must come from EVENTS in ./events.
 * Properties are counts and enums only - see the note in that file.
 */
export function track(name, properties = {}) {
  if (!isWeb) return;
  debug('track', name, properties);
  if (!ready) {
    enqueue(() => track(name, properties));
    return;
  }
  try {
    if (amplitude) amplitude.track(name, properties);
  } catch (err) {
    debug('track failed', err);
  }
  try {
    // Mirrored as a breadcrumb so a Sentry error shows the last actions the
    // visitor took before it, without having to cross-reference Amplitude.
    if (sentry) {
      sentry.addBreadcrumb({ category: 'event', message: name, data: properties, level: 'info' });
    }
  } catch (err) {
    debug('breadcrumb failed', err);
  }
}

/**
 * Screen view. Kept separate from track() because it also tags the Sentry scope,
 * so every error reports which screen it happened on.
 */
export function trackScreen(screen) {
  if (!isWeb || !screen) return;
  if (!ready) {
    enqueue(() => trackScreen(screen));
    return;
  }
  try {
    if (sentry) sentry.setTag('screen', screen);
  } catch (err) {
    debug('setTag failed', err);
  }
  track('screen_viewed', { screen });
}

/**
 * Report an error to Sentry.
 *
 * @param {unknown} error   the thrown value
 * @param {object}  context `{ where, ...extra }` - `where` is a stable label
 *                  ('data.posts-listener', 'AuthScreen.tossLogin') used to group
 *                  and filter, the rest lands in the event's extra data.
 */
export function captureError(error, context = {}) {
  const { where, ...extra } = context;
  if (!isWeb) return;
  debug('captureError', where, error);
  if (!ready) {
    enqueue(() => captureError(error, context));
    return;
  }
  if (!sentry) return;
  try {
    sentry.withScope(scope => {
      if (where) scope.setTag('where', where);
      if (Object.keys(extra).length) scope.setContext('detail', extra);
      sentry.captureException(error instanceof Error ? error : new Error(String(error)));
    });
  } catch (err) {
    debug('captureException failed', err);
  }
}
