/**
 * Web Push (VAPID + aes128gcm) for the BetBet website.
 *
 * Runs on Web Crypto only: no dependency, no Node API, so the same file works in
 * the Worker, in the Vite dev server and in the tests. A push is best effort —
 * every failure is counted, never thrown at the sweep that produced it.
 *
 * RFC 8291 (payload), RFC 8188 (encoding), RFC 8292 (VAPID).
 */

// The cause of a refund, in the words the app shows too: one copy, shared.
import { VOID_CAUSE_FALLBACK, VOID_CAUSE_TEXT } from '../shared/void-reasons.js';

const enc = new TextEncoder();

/** base64url without padding, for the VAPID key and the JWT parts. */
export function b64u(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(text) {
  const normal = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normal + '='.repeat((4 - (normal.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function concat(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function uint32be(value) {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

/** HKDF-SHA-256, the one primitive both RFC 8291 and RFC 8188 are built on. */
async function hkdf(ikm, salt, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

/**
 * The body of a push: a 16-byte salt, the record size, the sender's public key
 * and the AES-128-GCM ciphertext of the message followed by the `0x02` padding
 * delimiter the receiving browser expects.
 */
export async function encryptPayload(text, p256dh, auth) {
  const uaPublic = fromB64u(p256dh);
  const authSecret = fromB64u(auth);
  if (uaPublic.length !== 65) throw new Error('p256dh inválido');
  if (authSecret.length !== 16) throw new Error('auth inválido');

  const sender = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  const senderPublic = new Uint8Array(await crypto.subtle.exportKey('raw', sender.publicKey));
  const uaKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, sender.privateKey, 256),
  );

  // RFC 8291: the auth secret salts the key derivation, and the info binds both
  // public keys so a payload cannot be replayed to another subscription.
  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, senderPublic);
  const ikm = await hkdf(shared, authSecret, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);

  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(enc.encode(text), new Uint8Array([2]))),
  );

  return concat(salt, uint32be(4096), new Uint8Array([senderPublic.length]), senderPublic, cipher);
}

/** A short-lived ES256 JWT, signed with the VAPID private key. */
export async function vapidToken(claims, privateJwk) {
  const header = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: privateJwk.x, y: privateJwk.y, d: privateJwk.d, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${body}`)),
  );
  return `${header}.${body}.${b64u(signature)}`;
}

/** Sends one message to one subscription; returns the push service status. */
export async function sendPush(subscription, message, config, fetchImpl = fetch, now = Date.now()) {
  const origin = new URL(subscription.endpoint).origin;
  const jwt = await vapidToken(
    { aud: origin, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: config.subject },
    config.privateJwk,
  );
  const body = await encryptPayload(JSON.stringify(message), subscription.p256dh, subscription.auth);
  const response = await fetchImpl(subscription.endpoint, {
    method: 'POST',
    headers: {
      authorization: `vapid t=${jwt}, k=${config.publicKey}`,
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '86400',
      urgency: 'normal',
    },
    body,
  });
  return response.status;
}


/** The sentence for the refunded tickets of one player, cause and points included. */
function refundLine(counts) {
  const causes = [...new Set(Array.isArray(counts.causes) ? counts.causes : [])].filter(Boolean);
  // A ticket indexed before the stake was known still says why, just not how much.
  const points = counts.refund > 0 ? ` · +${counts.refund} pts` : '';
  if (counts.voided === 1) return `Devolvida: ${VOID_CAUSE_TEXT[causes[0]] ?? VOID_CAUSE_FALLBACK}${points}`;
  if (causes.length === 1) return `Devolvidas: ${VOID_CAUSE_TEXT[causes[0]] ?? VOID_CAUSE_FALLBACK}${points}`;
  return `${counts.voided} apostas devolvidas${points}`;
}

/**
 * The moment the referee closed the ticket, on the clock a Portuguese player
 * reads. Lisbon and London share the offset, so the summer hour comes out right
 * too; a runtime without the timezone database falls back to UTC.
 */
const LISBON_CLOCK = (() => {
  try {
    return new Intl.DateTimeFormat('pt-PT', {
      timeZone: 'Europe/Lisbon',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    return null;
  }
})();

function confirmedClock(now) {
  const at = new Date(Number(now) || 0);
  try {
    if (LISBON_CLOCK) return LISBON_CLOCK.format(at);
  } catch {
    /* the fallback below still names a minute */
  }
  return at.toISOString().slice(11, 16);
}

/** How the message reads: one ticket or a handful, and how they went. */
export function messageFor(counts, now) {
  const payout = Number(counts.payout) || 0;
  const won = Number(counts.won) || 0;
  const lost = Number(counts.lost) || 0;
  const voided = Number(counts.voided) || 0;
  const total = won + lost + voided;
  const title =
    total === 1
      ? won === 1
        ? 'Bilhete ganho'
        : voided === 1
          ? 'Bilhete devolvido'
          : 'Bilhete perdido'
      : total > 0 && voided === total
        ? `${total} bilhetes devolvidos`
        : `${total} bilhetes resolvidos`;
  const parts = [];
  // A win now says what it paid too; a refund already names its points.
  if (won) parts.push(`${won} ganho${won > 1 ? 's' : ''}${payout > 0 ? ` · +${payout} pts` : ''}`);
  if (lost) parts.push(`${lost} perdido${lost > 1 ? 's' : ''}`);
  if (voided) parts.push(refundLine(counts));
  return {
    title,
    // The minute follows the verdict, so the sentences a player already knows
    // keep their place and their words.
    body: `${parts.join(' · ')}. Confirmado às ${confirmedClock(now)}. Toca para ver o resultado.`,
    url: '/',
    tag: `betbet-${Math.floor(now / 60000)}`,
  };
}

/**
 * Tells every device of the players whose tickets just closed. One notification
 * per player per run, not one per ticket, so a busy night cannot spam a phone.
 */
export async function notifySettled(store, closed, config, options = {}) {
  if (!config?.publicKey || !config?.privateJwk || !config?.subject) {
    return { sent: 0, failed: 0, gone: 0 };
  }
  if (!Array.isArray(closed) || closed.length === 0) return { sent: 0, failed: 0, gone: 0 };

  const now = Number(options.now) || Date.now();
  const perAccount = new Map();
  for (const ticket of closed) {
    const counts = perAccount.get(ticket.accountId) ?? {
      won: 0,
      lost: 0,
      voided: 0,
      refund: 0,
      payout: 0,
      causes: [],
    };
    if (ticket.status === 'won') {
      counts.won += 1;
      counts.payout += Number(ticket.payout) || 0;
    } else if (ticket.status === 'void') {
      counts.voided += 1;
      counts.refund += Number(ticket.refund) || 0;
      if (ticket.reason) counts.causes.push(ticket.reason);
    } else counts.lost += 1;
    perAccount.set(ticket.accountId, counts);
  }

  let sent = 0;
  let failed = 0;
  let gone = 0;
  for (const [accountId, counts] of perAccount) {
    let subs;
    try {
      subs = await store.pushSubsFor(accountId);
    } catch {
      continue;
    }
    if (!subs || subs.length === 0) continue;
    const message = messageFor(counts, now);
    for (const subscription of subs) {
      try {
        const status = await sendPush(subscription, message, config, options.fetch ?? fetch, now);
        if (status >= 200 && status < 300) sent += 1;
        else if (status === 404 || status === 410) {
          // The browser dropped the subscription: forget it instead of retrying.
          gone += 1;
          await store.deletePushSub(subscription.endpoint, accountId).catch(() => undefined);
        } else failed += 1;
      } catch {
        failed += 1;
      }
    }
  }
  return { sent, failed, gone };
}

/** The VAPID material from the environment, or null when it is not configured. */
export function pushConfigFromEnv(env) {
  const publicKey = typeof env?.VAPID_PUBLIC_KEY === 'string' ? env.VAPID_PUBLIC_KEY.trim() : '';
  const subject = typeof env?.VAPID_SUBJECT === 'string' ? env.VAPID_SUBJECT.trim() : '';
  const raw = typeof env?.VAPID_PRIVATE_JWK === 'string' ? env.VAPID_PRIVATE_JWK.trim() : '';
  if (!publicKey || !subject || !raw) return null;
  try {
    const privateJwk = JSON.parse(raw);
    if (typeof privateJwk?.d !== 'string' || typeof privateJwk?.x !== 'string' || typeof privateJwk?.y !== 'string') {
      return null;
    }
    return { publicKey, subject, privateJwk };
  } catch {
    return null;
  }
}
