/**
 * Result notifications for the installed website.
 *
 * The service worker is the part that survives the app being closed: the server
 * pushes a message, the worker shows it. This module only does the browser side
 * of the handshake — permission, subscription and telling the server where to
 * send it. The Android shell (WebView) has no PushManager, so there it reports
 * "unsupported" instead of pretending.
 */

import { account, pushKey, pushSubscribe, pushUnsubscribe } from './account';

export type PushState = 'unsupported' | 'blocked' | 'off' | 'on' | 'unavailable';

/** Whether this browser can subscribe at all. */
export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification !== 'undefined'
  );
}

function urlBase64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normal = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normal + '='.repeat((4 - (normal.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** Where this device stands right now, from the browser's own state. */
export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return 'off';
  return Notification.permission === 'granted' ? 'on' : 'off';
}

/** Whether this page already told the server where its subscription is. */
let reconciled = false;

/**
 * Tells the server where this browser's subscription is, once per launch.
 *
 * A browser can rotate or drop its subscription on its own — iOS does it after
 * an update, and clearing site data starts over. The server would then keep an
 * address that no longer answers, and every result would fail in silence, which
 * looks exactly like a quiet night. Registering is idempotent, so one POST per
 * launch costs nothing and closes that gap.
 */
export async function reconcilePush(): Promise<PushState> {
  const state = await pushState();
  if (state !== 'on' || reconciled || !account()) return state;
  reconciled = true;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    const json = subscription?.toJSON();
    const p256dh = json?.keys?.p256dh;
    const auth = json?.keys?.auth;
    if (!json?.endpoint || !p256dh || !auth) return state;
    await pushSubscribe({ endpoint: json.endpoint, keys: { p256dh, auth } });
  } catch {
    /* offline or signed out: the next launch tries again */
  }
  return state;
}

/**
 * Asks for permission and registers this device. Returns the state it ended in,
 * so the screen can show exactly what happened (refused, blocked, no key).
 */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  if (!account()) return 'off';

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off';

  const { key } = await pushKey();
  if (!key) return 'unavailable';

  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToBytes(key),
    });
  }
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return 'unavailable';
  await pushSubscribe({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } });
  return 'on';
}

/** Forgets this device on the server first, then in the browser. */
export async function disablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription) {
    await pushUnsubscribe(subscription.endpoint).catch(() => undefined);
    await subscription.unsubscribe().catch(() => undefined);
  }
  return 'off';
}
