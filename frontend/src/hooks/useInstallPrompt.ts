import { useCallback, useEffect, useState } from 'react';
import { isStandalone } from '../lib/push';

/**
 * Chrome/Edge's non-standard install prompt event. It can only be prompted
 * once, and only after the browser has decided the app is installable.
 */
export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const BANNER_DISMISSED_KEY = 'parkping_install_banner_dismissed';

function readBannerDismissed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(BANNER_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

// Shared module-level store so an early `beforeinstallprompt` event fired on
// the landing page is still available in the lazy-loaded dashboard/settings.
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installedState = typeof window !== 'undefined' ? isStandalone() : false;
let bannerDismissedState = readBannerDismissed();
let listenersInitialized = false;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

/** Attach the global PWA install listeners once (safe to call repeatedly). */
export function initInstallPrompt(): void {
  if (listenersInitialized || typeof window === 'undefined') return;
  listenersInitialized = true;

  window.addEventListener('beforeinstallprompt', (event) => {
    // Stop Chrome's default mini-infobar so we can show our own button.
    event.preventDefault();
    if (isStandalone()) {
      installedState = true;
      deferredPrompt = null;
      notify();
      return;
    }
    installedState = false;
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });

  window.addEventListener('appinstalled', () => {
    installedState = true;
    deferredPrompt = null;
    bannerDismissedState = true;
    try {
      window.localStorage.setItem(BANNER_DISMISSED_KEY, '1');
    } catch {
      /* storage can be unavailable in private modes */
    }
    notify();
  });

  if (typeof window.matchMedia === 'function') {
    const displayMode = window.matchMedia('(display-mode: standalone)');
    displayMode.addEventListener?.('change', () => {
      if (isStandalone()) {
        installedState = true;
        deferredPrompt = null;
        notify();
      }
    });
  }

  if (isStandalone()) installedState = true;
}

export interface InstallPromptState {
  /** True when a one-tap native install prompt is available right now. */
  canInstall: boolean;
  /** True when running as an installed PWA / Home Screen app. */
  installed: boolean;
  /** True while the native install prompt is open. */
  prompting: boolean;
  /** True when the user dismissed the optional dashboard banner. */
  bannerDismissed: boolean;
  promptInstall: () => Promise<boolean>;
  dismissBanner: () => void;
}

/**
 * Exposes the captured install prompt so the UI can show a crisp one-tap
 * "Install ParkPing App" button on Android Chrome/Edge and hide it once the
 * app is installed. Also tracks the dismissible dashboard banner.
 */
export function useInstallPrompt(): InstallPromptState {
  const [, setTick] = useState(0);
  const [prompting, setPrompting] = useState(false);

  useEffect(() => {
    initInstallPrompt();
    const listener = () => setTick((tick) => tick + 1);
    listeners.add(listener);
    // Re-render once on mount in case the state changed before subscribing.
    listener();
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<boolean> => {
    const event = deferredPrompt;
    if (!event) return false;
    setPrompting(true);
    try {
      await event.prompt();
      const choice = await event.userChoice;
      // A captured event can only be prompted once; drop it either way.
      deferredPrompt = null;
      if (choice.outcome === 'accepted') {
        installedState = true;
        notify();
        return true;
      }
      notify();
      return false;
    } catch {
      deferredPrompt = null;
      notify();
      return false;
    } finally {
      setPrompting(false);
    }
  }, []);

  const dismissBanner = useCallback(() => {
    bannerDismissedState = true;
    try {
      window.localStorage.setItem(BANNER_DISMISSED_KEY, '1');
    } catch {
      /* ignore */
    }
    notify();
  }, []);

  return {
    canInstall: Boolean(deferredPrompt) && !installedState,
    installed: installedState,
    prompting,
    bannerDismissed: bannerDismissedState,
    promptInstall,
    dismissBanner,
  };
}
