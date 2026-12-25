import { api } from './api';
import type { PushSubscriptionPayload } from './types';

/**
 * 100% free Web Push helpers for the installable ParkPing PWA.
 * Uses the browser's native Push API + VAPID, so there is no paid service.
 */

const SERVICE_WORKER_URL = '/sw.js';
const SERVICE_WORKER_SCOPE = '/';
const PUSH_OWNER_STORAGE_KEY = 'parkping_push_owner';

/** True on iPhone / iPad / iPod (including iPadOS reporting a desktop Mac UA). */
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const iPhoneLike = /iPad|iPhone|iPod/.test(ua);
  const iPadOSDesktopMode = /Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1;
  return iPhoneLike || iPadOSDesktopMode;
}

/** True when ParkPing is running as an installed PWA / Home Screen app. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const displayMode =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return displayMode || iosStandalone;
}

/** True on iPhone/iPad Safari tabs where iOS only allows push after "Add to Home Screen". */
export function needsIOSInstall(): boolean {
  return isIOS() && !isStandalone();
}

/** Current browser Notification permission, or 'unsupported' when unavailable. */
export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

/** True when the user has permanently blocked notifications for ParkPing. */
export function isNotificationDenied(): boolean {
  return getNotificationPermission() === 'denied';
}

const IN_APP_BROWSER_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: 'WhatsApp', pattern: /WhatsApp/i },
  { name: 'Telegram', pattern: /Telegram/i },
  { name: 'Instagram', pattern: /Instagram/i },
  { name: 'Facebook', pattern: /FBAN|FBAV|FB_IAB|FBIOS|Messenger|Orca/i },
  { name: 'Google app', pattern: /\bGSA\//i },
  { name: 'TikTok', pattern: /BytedanceWebview|musical_ly|TikTok/i },
  { name: 'Snapchat', pattern: /Snapchat/i },
  { name: 'LinkedIn', pattern: /LinkedInApp|LinkedIn/i },
  { name: 'X', pattern: /TwitterAndroid|Twitter/i },
  { name: 'LINE', pattern: /\bLine\//i },
  { name: 'WeChat', pattern: /MicroMessenger/i },
  { name: 'Pinterest', pattern: /Pinterest/i },
];

/**
 * Detects in-app / Custom Tab browsers (WhatsApp, Telegram, Instagram,
 * Facebook, Google app, Android WebView, etc.) where push + install are blocked.
 * Returns the app name for friendly copy, or null in a normal browser.
 */
export function getInAppBrowserName(): string | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  if (!ua) return null;

  for (const { name, pattern } of IN_APP_BROWSER_PATTERNS) {
    if (pattern.test(ua)) return name;
  }

  // Android WebView: Chrome/WebView UAs include "; wv)" or a bare Android
  // WebView Version/4.0 string without a Chrome token.
  if (/;\s*wv\)/i.test(ua) || /(?:^|[;\s])wv(?:[;\s)]|$)/i.test(ua)) {
    return 'Android WebView';
  }
  if (/\bAndroid\b/i.test(ua) && /Version\/[\d.]+/i.test(ua) && !/Chrome\//i.test(ua)) {
    return 'Android WebView';
  }

  return null;
}

/** True when ParkPing is open inside an in-app / WebView browser. */
export function isInAppBrowser(): boolean {
  return getInAppBrowserName() !== null;
}

/** Feature check for Service Worker + Push + Notifications. */
export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function readRememberedPushOwner(): string | null {
  try {
    return window.localStorage.getItem(PUSH_OWNER_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function rememberPushOwner(userId: string | null): void {
  try {
    if (userId) window.localStorage.setItem(PUSH_OWNER_STORAGE_KEY, userId);
    else window.localStorage.removeItem(PUSH_OWNER_STORAGE_KEY);
  } catch {
    /* localStorage can be unavailable in private modes. */
  }
}

/** True when this browser has a push subscription that belongs to this account. */
export async function isPushEnabledForUser(userId: string): Promise<boolean> {
  const subscription = await getCurrentPushSubscription();
  if (!subscription) return false;
  const remembered = readRememberedPushOwner();
  // If storage was cleared, an existing subscription on this browser is treated as enabled.
  return remembered === null || remembered === userId;
}

async function ensureServiceWorker(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator)) {
    throw new Error('Service workers are not supported in this browser.');
  }
  try {
    return await navigator.serviceWorker.register(SERVICE_WORKER_URL, {
      scope: SERVICE_WORKER_SCOPE,
    });
  } catch {
    throw new Error(
      'Could not register the notification service worker. Open ParkPing over HTTPS and try again.',
    );
  }
}

/**
 * Registers /sw.js on app startup so the PWA can receive push events even when
 * the tab is closed. Safe to call on every load; failures are swallowed.
 */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    return await ensureServiceWorker();
  } catch {
    return null;
  }
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  try {
    const registration = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_SCOPE);
    if (!registration) return null;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/** VAPID public keys are URL-safe base64; PushManager expects raw bytes. */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const normalized = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(normalized);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Requests notification permission, registers /sw.js, subscribes with the
 * server's VAPID public key, and saves the subscription to the backend.
 */
export async function enablePushAlerts(): Promise<PushSubscriptionPayload> {
  if (!isPushSupported()) {
    throw new Error(
      isIOS()
        ? 'On iPhone, tap Share → Add to Home Screen first to enable push notifications.'
        : 'Push notifications are not supported in this browser. Try Chrome, Edge, or Firefox.',
    );
  }

  if (Notification.permission === 'denied') {
    throw new Error(
      'Notifications are blocked for ParkPing. Allow notifications in your browser site settings, then try again.',
    );
  }

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      needsIOSInstall()
        ? 'On iPhone, tap Share → Add to Home Screen first to enable push notifications.'
        : 'Notification permission was not granted. Allow notifications to enable push alerts.',
    );
  }

  const keyInfo = await api.getPushPublicKey();
  if (!keyInfo.configured || !keyInfo.publicKey) {
    throw new Error(
      'Push alerts are not configured on the server yet. Add VAPID keys in backend/.env and restart the server.',
    );
  }

  await ensureServiceWorker();
  const registration = await navigator.serviceWorker.ready;
  const pushManager = registration.pushManager;
  const applicationServerKey = urlBase64ToUint8Array(keyInfo.publicKey);

  let subscription = await pushManager.getSubscription();
  if (subscription) {
    const existingKey = subscription.options?.applicationServerKey ?? null;
    const matches =
      existingKey !== null && sameBytes(new Uint8Array(existingKey), applicationServerKey);
    if (!matches) {
      // Server VAPID keys changed: drop the stale subscription and re-subscribe.
      await api.unsubscribePush(subscription.endpoint).catch(() => undefined);
      await subscription.unsubscribe().catch(() => false);
      subscription = null;
    }
  }

  if (!subscription) {
    subscription = await pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  }

  const json = subscription.toJSON();
  const endpoint = json.endpoint ?? subscription.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!endpoint || !p256dh || !auth) {
    throw new Error('The browser returned an incomplete push subscription. Please try again.');
  }

  await api.subscribePush({ endpoint, keys: { p256dh, auth } });
  return { endpoint, keys: { p256dh, auth } };
}

/**
 * Removes this device's subscription from the backend and unsubscribes the
 * browser. Other devices signed in to the same account stay enabled.
 */
export async function disablePushAlerts(): Promise<number> {
  if (!isPushSupported()) return 0;
  const registration = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_SCOPE);
  const subscription = registration ? await registration.pushManager.getSubscription() : null;
  if (!subscription) {
    rememberPushOwner(null);
    return 0;
  }

  const result = await api.unsubscribePush(subscription.endpoint);
  await subscription.unsubscribe().catch(() => false);
  rememberPushOwner(null);
  return result.removed;
}
