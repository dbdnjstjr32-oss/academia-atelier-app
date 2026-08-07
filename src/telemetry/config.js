/**
 * Telemetry credentials.
 *
 * Both values below are WRITE-ONLY public identifiers by design - a Sentry DSN
 * and an Amplitude API key can only ingest data, never read it - so shipping
 * them inside the web bundle is the vendors' intended setup, exactly like the
 * Firebase web config in src/firebase.js.
 *
 * They are still read from EXPO_PUBLIC_* first so a fork / a second Toss app
 * can point at its own projects without editing source. `expo export --platform
 * web` (the granite build command) inlines EXPO_PUBLIC_* at build time and
 * reads a root `.env` automatically.
 */
export const SENTRY_DSN = process.env.EXPO_PUBLIC_SENTRY_DSN || '';

export const AMPLITUDE_API_KEY = process.env.EXPO_PUBLIC_AMPLITUDE_API_KEY || '';

// Tags every event/error so Toss production traffic is separable from local
// browser testing. Resolved at runtime by initTelemetry when left unset.
export const ENVIRONMENT = process.env.EXPO_PUBLIC_TELEMETRY_ENV || '';

// Shows up as the Sentry release; bump with app.json's version so a spike in
// errors can be pinned to a specific build.
export const RELEASE = process.env.EXPO_PUBLIC_RELEASE || 'academia-atelier@1.0.0';

// Logs every event to the console instead of silently dropping it when no keys
// are configured, so the instrumentation can be verified locally.
export const DEBUG_TELEMETRY = process.env.EXPO_PUBLIC_TELEMETRY_DEBUG === '1' || __DEV__;
