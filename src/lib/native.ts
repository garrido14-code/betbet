/** Thin layer over the Android wrapper: native notifications, vibration, prefs. */

import { t } from './i18n';

interface Bridge {
  notify?: (title: string, body: string) => void;
  vibrate?: (ms: number) => void;
  shareText?: (title: string, text: string) => void;
  copyText?: (text: string) => void;
  pasteText?: () => string;
}

const HAPTICS_KEY = 'betbet.haptics.v1';

function bridge(): Bridge | undefined {
  return (window as unknown as { BetBetNative?: Bridge }).BetBetNative;
}

export function hapticsEnabled(): boolean {
  try {
    return localStorage.getItem(HAPTICS_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setHaptics(on: boolean) {
  try {
    localStorage.setItem(HAPTICS_KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
}

export function buzz(ms = 12) {
  if (!hapticsEnabled()) return;
  try {
    bridge()?.vibrate?.(ms);
  } catch {
    /* the wrapper may not expose it */
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(ms);
    } catch {
      /* ignore */
    }
  }
}

export function hasSystemNotifications(): boolean {
  if (bridge()?.notify) return true;
  return typeof Notification !== 'undefined';
}

export function requestNotifications() {
  try {
    if (bridge()?.notify) {
      bridge()!.notify!('BetBet', t('Alertas de golos e jogos ativados.'));
      return;
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
  } catch {
    /* ignore */
  }
}

/** Opens the Android share sheet with the text, so a backup can be saved anywhere. */
export function shareText(text: string, title = 'BetBet'): boolean {
  const native = bridge();
  if (native?.shareText) {
    try {
      native.shareText(title, text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function copyText(text: string): boolean {
  const native = bridge();
  if (native?.copyText) {
    try {
      native.copyText(text);
      return true;
    } catch {
      return false;
    }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
    return true;
  }
  return false;
}

/** Reads the clipboard, when the wrapper exposes it (Android only). */
export function pasteText(): string {
  const native = bridge();
  if (!native?.pasteText) return '';
  try {
    return native.pasteText() ?? '';
  } catch {
    return '';
  }
}

export function systemNotify(title: string, body: string) {
  try {
    const native = bridge();
    if (native?.notify) {
      native.notify(title, body);
      return;
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
  } catch {
    /* notifications are best-effort */
  }
}
