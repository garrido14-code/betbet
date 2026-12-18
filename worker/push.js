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
import { voidCauseText } from './i18n.js';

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
function refundLine(counts, lang = 'pt') {
  const causes = [...new Set(Array.isArray(counts.causes) ? counts.causes : [])].filter(Boolean);
  // A ticket indexed before the stake was known still says why, just not how much.
  const points = counts.refund > 0 ? ` · +${counts.refund} pts` : '';
  const causeOf = (key) =>
    lang === 'en'
      ? voidCauseText('en', key, 'the leg did not count')
      : (VOID_CAUSE_TEXT[key] ?? VOID_CAUSE_FALLBACK);
  if (lang === 'en') {
    if (counts.voided === 1 || causes.length === 1) return `Refunded: ${causeOf(causes[0])}${points}`;
    return `${counts.voided} bets refunded${points}`;
  }
  if (counts.voided === 1) return `Devolvida: ${causeOf(causes[0])}${points}`;
  if (causes.length === 1) return `Devolvidas: ${causeOf(causes[0])}${points}`;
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

/**
 * XP as the app shows it: two decimals and a Portuguese comma, so the message
 * and the screen never disagree about what a win was worth.
 */
function xpText(value, lang = 'pt') {
  return (Number(value) || 0).toFixed(2).replace('.', lang === 'en' ? '.' : ',');
}

/** How the message reads: one ticket or a handful, and how they went. */
export function messageFor(counts, now, lang = 'pt') {
  const payout = Number(counts.payout) || 0;
  const xp = Number(counts.xp) || 0;
  const won = Number(counts.won) || 0;
  const lost = Number(counts.lost) || 0;
  const voided = Number(counts.voided) || 0;
  const total = won + lost + voided;
  const en = lang === 'en';
  const title = en
    ? total === 1
      ? won === 1
        ? 'Ticket won'
        : voided === 1
          ? 'Ticket refunded'
          : 'Ticket lost'
      : total > 0 && voided === total
        ? `${total} tickets refunded`
        : `${total} tickets settled`
    : total === 1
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
  if (won) {
    parts.push(
      en
        ? `${won} won${payout > 0 ? ` · +${payout} pts` : ''}`
        : `${won} ganho${won > 1 ? 's' : ''}${payout > 0 ? ` · +${payout} pts` : ''}`,
    );
  }
  if (xp > 0) parts.push(`+${xpText(xp, lang)} XP`);
  else if (xp < 0) parts.push(`${xpText(xp, lang)} XP`);
  if (lost) parts.push(en ? `${lost} lost` : `${lost} perdido${lost > 1 ? 's' : ''}`);
  if (voided) parts.push(refundLine(counts, lang));
  // One ticket in the message is one ticket to open: the tap lands on it. With
  // several, one tap cannot choose, so the app itself is the destination.
  const bets = Array.isArray(counts.bets) ? counts.bets.filter(Boolean) : [];
  const bet = total === 1 && bets.length === 1 ? bets[0] : null;
  return {
    title,
    // The minute follows the verdict, so the sentences a player already knows
    // keep their place and their words.
    body: en
      ? `${parts.join(' · ')}. Confirmed at ${confirmedClock(now)}. Tap to see the result.`
      : `${parts.join(' · ')}. Confirmado às ${confirmedClock(now)}. Toca para ver o resultado.`,
    url: bet === null ? '/' : `/?bet=${encodeURIComponent(String(bet))}`,
    tag: bet === null ? `betbet-${Math.floor(now / 60000)}` : `betbet-bet-${bet}`,
  };
}

/**
 * A multiple that is still waiting on other legs but has just lost one of them:
 * the ticket did not close, but what it can pay changed, and the number the
 * player last saw is no longer the one that applies.
 *
 * One ticket gives the odds it now pays and a link straight to it; several give
 * the list of new odds and the app's own page, since one tap cannot open all.
 */
export function messageForOpenVoid(tickets, now, lang = 'pt') {
  const list = (Array.isArray(tickets) ? tickets : []).filter((ticket) => Number(ticket?.odds) > 0);
  const odd = (value) => Number(value).toFixed(2);
  const en = lang === 'en';
  if (list.length === 1) {
    const cause = en
      ? voidCauseText('en', list[0].cause, '')
      : (VOID_CAUSE_TEXT[list[0].cause] ?? null);
    return {
      title: en ? 'Selection voided' : 'Seleção anulada',
      body: en
        ? `Leg voided${cause ? `: ${cause}` : ''}. Your multiple now has odd ${odd(
            list[0].odds,
          )}. Tap to see the ticket.`
        : `Perna anulada${cause ? `: ${cause}` : ''}. A tua múltipla fica com odd ${odd(
            list[0].odds,
          )}. Toca para ver o bilhete.`,
      url: `/?bet=${encodeURIComponent(String(list[0].betId ?? ''))}`,
      tag: `betbet-bet-${list[0].betId}`,
    };
  }
  return {
    title: en ? `${list.length} selections voided` : `${list.length} seleções anuladas`,
    body: en
      ? `Open multiples with new odds: ${list.map((ticket) => odd(ticket.odds)).join(', ')}. Tap to see the tickets.`
      : `Múltiplas abertas com odd nova: ${list.map((ticket) => odd(ticket.odds)).join(', ')}. Toca para ver os bilhetes.`,
    url: '/',
    tag: `betbet-open-void-${Math.floor(Number(now) / 60000)}`,
  };
}

/**
 * A ticket whose first match is about to start: how many minutes are left, and
 * the ticket to open. One ticket names it; several name the first one.
 */
export function messageForKickoff(tickets, now, lang = 'pt') {
  const list = (Array.isArray(tickets) ? tickets : []).filter((ticket) => ticket && ticket.betId);
  if (list.length === 0) return null;
  const en = lang === 'en';
  const minutes = (kickoff) => Math.max(1, Math.round((Number(kickoff) - Number(now)) / 60000));
  if (list.length === 1) {
    return {
      title: en ? 'Your ticket is about to start' : 'O teu bilhete vai começar',
      body: en
        ? `${minutes(list[0].kickoff)} min to kick-off. Tap to see the ticket.`
        : `Faltam ${minutes(list[0].kickoff)} min para o apito inicial. Toca para ver o bilhete.`,
      url: `/?bet=${encodeURIComponent(String(list[0].betId))}`,
      tag: `betbet-bet-${list[0].betId}`,
    };
  }
  const first = list.reduce((soonest, ticket) => Math.min(soonest, Number(ticket.kickoff) || soonest), Infinity);
  return {
    title: en ? `${list.length} tickets are about to start` : `${list.length} bilhetes vão começar`,
    body: en
      ? `The first starts in ${minutes(first)} min. Tap to see the tickets.`
      : `O primeiro arranca em ${minutes(first)} min. Toca para ver os bilhetes.`,
    url: '/',
    tag: `betbet-kickoff-${Math.floor(Number(now) / 60000)}`,
  };
}

/** How long before the whistle an open ticket is announced. */
export const KICKOFF_SOON_MS = 20 * 60 * 1000;
/** Rows one run may queue, so a busy minute cannot flood the queue. */
const KICKOFF_LIMIT = 50;

/**
 * Warns a player that a ticket is about to start. The ticket is marked before its
 * row is queued, so a later sweep never repeats the same one. The row goes
 * through the queue and is delivered and cleared in the same run; it is never
 * kept for the morning, because a warning read after the whistle is worse than
 * none. The quiet window is respected by not warning at all.
 */
export async function notifyKickoffs(store, config, options = {}) {
  const silent = { sent: 0, failed: 0, gone: 0 };
  if (!config?.publicKey || !config?.privateJwk || !config?.subject) return silent;
  const now = Number(options.now) || Date.now();
  // `quiet` is the same decision the clock makes; a run may name the side of the
  // window it acts on, as the sweep does.
  const quiet = typeof options.quiet === 'boolean' ? options.quiet : quietHours(now);
  if (quiet) return silent;
  if (typeof store.dueKickoffs !== 'function') return silent;

  let due = [];
  try {
    due = (await store.dueKickoffs(now, now + KICKOFF_SOON_MS, KICKOFF_LIMIT)) ?? [];
  } catch {
    return silent;
  }

  let queued = 0;
  for (const row of due) {
    if (!row?.accountId || !row?.betId) continue;
    let fresh = false;
    try {
      fresh = await store.markKickoffWarned(row.accountId, row.betId, now);
    } catch {
      fresh = false;
    }
    if (!fresh) continue;
    try {
      await store.queuePush(row.accountId, 'kickoff', JSON.stringify(row), now);
      queued += 1;
    } catch {
      /* nothing to deliver */
    }
  }
  if (queued === 0) return silent;

  let rows = [];
  try {
    rows = ((await store.queuedPushes(300)) ?? []).filter((row) => row.kind === 'kickoff');
  } catch {
    return silent;
  }
  const perAccount = new Map();
  for (const row of rows) {
    let data;
    try {
      data = JSON.parse(row.data);
    } catch {
      continue;
    }
    if (!data?.betId) continue;
    const list = perAccount.get(row.accountId) ?? [];
    list.push(data);
    perAccount.set(row.accountId, list);
  }

  const total = { sent: 0, failed: 0, gone: 0 };
  for (const [accountId, list] of perAccount) {
    if (!messageForKickoff(list, now)) continue;
    const result = await deliver(
      store,
      accountId,
      (lang) => messageForKickoff(list, now, lang),
      config,
      options,
      now,
    );
    total.sent += result.sent;
    total.failed += result.failed;
    total.gone += result.gone;
  }
  try {
    await store.clearQueuedPushes?.(rows.map((row) => row.id));
  } catch {
    /* the next run drops them before they could be read as a night of results */
  }
  return total;
}

/** Sends one message to every device of one player; forgets the dead endpoints. */
async function deliver(store, accountId, messageOrFactory, config, options, now) {
  let subs;
  try {
    subs = await store.pushSubsFor(accountId);
  } catch {
    return { sent: 0, failed: 0, gone: 0 };
  }
  const out = { sent: 0, failed: 0, gone: 0 };
  if (!subs || subs.length === 0) return out;
  for (const subscription of subs) {
    // The outcome is kept on the subscription, so the account screen can say
    // whether the last send arrived instead of leaving a silent phone to guess.
    const note = (status) =>
      store.notePushDelivery?.(subscription.endpoint, accountId, status, now).catch(() => undefined);
    try {
      const message =
        typeof messageOrFactory === 'function'
          ? messageOrFactory(subscription.lang === 'en' ? 'en' : 'pt')
          : messageOrFactory;
      const status = await sendPush(subscription, message, config, options.fetch ?? fetch, now);
      if (status >= 200 && status < 300) {
        out.sent += 1;
        await note('sent');
      } else if (status === 404 || status === 410) {
        // The browser dropped the subscription: forget it instead of retrying.
        out.gone += 1;
        await store.deletePushSub(subscription.endpoint, accountId).catch(() => undefined);
      } else {
        out.failed += 1;
        await note('failed');
      }
    } catch {
      out.failed += 1;
      await note('failed');
    }
  }
  return out;
}

/**
 * Tells every device of one player that an open multiple changed price, once per
 * player per run: two legs annulled in the same ticket are one piece of news.
 */
export async function notifyOpenVoids(store, tickets, config, options = {}) {
  if (!config?.publicKey || !config?.privateJwk || !config?.subject) {
    return { sent: 0, failed: 0, gone: 0 };
  }
  if (!Array.isArray(tickets) || tickets.length === 0) return { sent: 0, failed: 0, gone: 0 };

  const now = Number(options.now) || Date.now();
  const perAccount = new Map();
  for (const ticket of tickets) {
    if (!ticket || !ticket.accountId) continue;
    // Without a price there is nothing this message could promise.
    if (!(Number(ticket.odds) > 0)) continue;
    // A ticket announced twice keeps only its latest price.
    const byBet = perAccount.get(ticket.accountId) ?? new Map();
    byBet.set(ticket.betId, ticket);
    perAccount.set(ticket.accountId, byBet);
  }

  const total = { sent: 0, failed: 0, gone: 0 };
  for (const [accountId, byBet] of perAccount) {
    const list = [...byBet.values()];
    const result = await deliver(
      store,
      accountId,
      (lang) => messageForOpenVoid(list, now, lang),
      config,
      options,
      now,
    );
    total.sent += result.sent;
    total.failed += result.failed;
    total.gone += result.gone;
  }
  return total;
}

/**
 * The hour a Portuguese player reads right now, as minutes after midnight. A
 * runtime without the timezone database falls back to UTC, which in Portugal is
 * never more than an hour off — the quiet window is not a legal deadline.
 */
function clockMinutes(now) {
  const at = new Date(Number(now) || 0);
  try {
    if (LISBON_CLOCK) {
      const parts = LISBON_CLOCK.formatToParts(at);
      const hour = Number(parts.find((part) => part.type === 'hour')?.value);
      const minute = Number(parts.find((part) => part.type === 'minute')?.value);
      if (Number.isFinite(hour) && Number.isFinite(minute)) return hour * 60 + minute;
    }
  } catch {
    /* the fallback below still names a time */
  }
  return at.getUTCHours() * 60 + at.getUTCMinutes();
}

/** Nothing is pushed between these hours, Lisbon time: a phone may be asleep. */
const QUIET_FROM = 23 * 60 + 30;
const QUIET_UNTIL = 8 * 60;

/** Whether this instant falls in the quiet window (23:30 to 08:00, Lisbon). */
export function quietHours(now = Date.now()) {
  const minutes = clockMinutes(now);
  return minutes >= QUIET_FROM || minutes < QUIET_UNTIL;
}

/**
 * The news of a whole night, told once when the quiet window ends: how many
 * tickets were settled, what they paid or gave back, and which multiples are
 * still open with a new price. One notification, not a night's worth.
 */
export function messageForMorning({ counts = {}, tickets = [] } = {}, now, lang = 'pt') {
  const won = Number(counts.won) || 0;
  const lost = Number(counts.lost) || 0;
  const voided = Number(counts.voided) || 0;
  const payout = Number(counts.payout) || 0;
  const en = lang === 'en';
  const parts = [];
  if (won) {
    parts.push(
      en
        ? `${won} won${payout > 0 ? ` · +${payout} pts` : ''}`
        : `${won} ganho${won > 1 ? 's' : ''}${payout > 0 ? ` · +${payout} pts` : ''}`,
    );
  }
  if (lost) parts.push(en ? `${lost} lost` : `${lost} perdido${lost > 1 ? 's' : ''}`);
  if (voided) parts.push(refundLine(counts, lang));
  const changed = (Array.isArray(tickets) ? tickets : []).filter((ticket) => Number(ticket?.odds) > 0);
  if (changed.length === 1) {
    parts.push(
      en
        ? `1 multiple now has odd ${Number(changed[0].odds).toFixed(2)}`
        : `1 múltipla ficou com odd ${Number(changed[0].odds).toFixed(2)}`,
    );
  } else if (changed.length > 1) {
    parts.push(
      en
        ? `${changed.length} multiples have new odds`
        : `${changed.length} múltiplas ficaram com odd nova`,
    );
  }
  return {
    title: en ? 'Night summary' : 'Resumo da noite',
    body: en
      ? `Overnight: ${parts.join(' · ')}. Tap to see the result.`
      : `Durante a noite: ${parts.join(' · ')}. Toca para ver o resultado.`,
    // Several tickets, one tap: the app itself is the only destination that
    // makes sense for a summary.
    url: '/',
    tag: 'betbet-morning',
  };
}

/** The prefix of a row a rehearsal wrote: never told in a real morning. */
export const TEST_KIND = 'test-';

/** Whether this queued row came from the rehearsal rather than a real night. */
function isTestRow(row) {
  return typeof row?.kind === 'string' && row.kind.startsWith(TEST_KIND);
}

/**
 * Keeps tonight's news until morning instead of waking a phone at 03:00. One row
 * per ticket, so the flush can count a whole night into a single message.
 *
 * `test` marks the rows the rehearsal writes, so the real 08:00 flush can throw
 * them away instead of counting them as a night of results.
 */
export async function queueForMorning(store, { closed = [], openVoids = [], test = false } = {}, now) {
  const at = Number(now) || Date.now();
  const prefix = test ? TEST_KIND : '';
  const rows = [
    ...closed.map((ticket) => ['settled', ticket]),
    ...openVoids.map((ticket) => ['open-void', ticket]),
  ];
  for (const [kind, ticket] of rows) {
    if (!ticket?.accountId) continue;
    await store
      .queuePush?.(ticket.accountId, `${prefix}${kind}`, JSON.stringify(ticket), at)
      .catch(() => undefined);
  }
}

/**
 * Sends every player one summary of what happened while they slept, then drops
 * the rows. Called on the first sweep after the quiet window ends.
 *
 * A summary that reaches no device at all is kept for exactly one more sweep: a
 * push service answering 5xx once must not cost a player a whole night of news.
 * An account with any successful device is never told twice, and a night with no
 * device left to try is dropped as before.
 */
export async function flushMorning(store, config, options = {}) {
  const started = { sent: 0, failed: 0, gone: 0, accounts: 0, retried: 0 };
  if (!config?.publicKey || !config?.privateJwk || !config?.subject) return started;
  let rows = [];
  try {
    rows = (await store.queuedPushes?.(300)) ?? [];
  } catch {
    return started;
  }
  // The rehearsal route flushes one player at a time: anything the other players
  // kept for their own morning stays in the queue.
  if (options.accountId) rows = rows.filter((row) => row.accountId === options.accountId);
  // A kick-off warning is delivered by the sweep that made it, so one found here
  // is stale: the match has started. It is dropped, never counted as a night.
  const stale = rows.filter((row) => row.kind === 'kickoff');
  if (stale.length > 0) {
    rows = rows.filter((row) => row.kind !== 'kickoff');
    try {
      await store.clearQueuedPushes?.(stale.map((row) => row.id));
    } catch {
      /* dropped again before the next morning */
    }
  }
  if (rows.length === 0) return started;

  // A sample is never told in a real morning: the rows a rehearsal left unsent
  // are dropped here without being counted, and a real night's rows are never
  // spent by a rehearsal (`tests: 'only'` reads the samples instead).
  const samples = rows.filter(isTestRow);
  const real = rows.filter((row) => !isTestRow(row));
  const tell = options.tests === 'only' ? samples : real;
  const discard = options.tests === 'only' ? [] : samples;
  const dropIds = discard.map((row) => row.id);
  if (tell.length === 0) {
    if (dropIds.length > 0) await store.clearQueuedPushes?.(dropIds).catch(() => undefined);
    return started;
  }

  const now = Number(options.now) || Date.now();
  const perAccount = new Map();
  for (const row of tell) {
    let data;
    try {
      data = JSON.parse(row.data);
    } catch {
      continue;
    }
    if (!data || !row.accountId) continue;
    const kind = isTestRow(row) ? row.kind.slice(TEST_KIND.length) : row.kind;
    const batch = perAccount.get(row.accountId) ?? {
      counts: { won: 0, lost: 0, voided: 0, refund: 0, payout: 0, causes: [] },
      tickets: new Map(),
      closed: new Set(),
    };
    if (kind === 'open-void') {
      batch.tickets.set(data.betId, data);
    } else {
      // A ticket that then closed during the same night is no longer "a multiple
      // with a new odd": the settled line already tells it, so the price kept
      // for it is dropped below and not counted twice.
      if (data.betId) batch.closed.add(String(data.betId));
      if (data.status === 'won') {
        batch.counts.won += 1;
        batch.counts.payout += Number(data.payout) || 0;
      } else if (data.status === 'void') {
        batch.counts.voided += 1;
        batch.counts.refund += Number(data.refund) || 0;
        if (data.reason) batch.counts.causes.push(data.reason);
      } else {
        batch.counts.lost += 1;
      }
    }
    perAccount.set(row.accountId, batch);
  }

  // Accounts whose summary reached no device at all, and might reach one later.
  const retry = new Set();
  for (const [accountId, batch] of perAccount) {
    const tickets = [...batch.tickets.values()].filter(
      (ticket) => !batch.closed.has(String(ticket.betId ?? '')),
    );
    const morning = { counts: batch.counts, tickets };
    const result = await deliver(
      store,
      accountId,
      (lang) => messageForMorning(morning, now, lang),
      config,
      options,
      now,
    );
    started.sent += result.sent;
    started.failed += result.failed;
    started.gone += result.gone;
    started.accounts += 1;
    // One device that took it is enough: the player already has the news.
    if (result.sent === 0 && result.failed > 0) retry.add(accountId);
  }

  // A row is written with `attempts` 0, and this is the only place that raises
  // it: the second sweep that fails drops the rows instead of looping forever.
  // A rehearsal's samples are never kept either: it is already a test.
  const kept = new Set();
  if (options.tests !== 'only' && typeof store.bumpQueuedPushes === 'function') {
    const retryIds = tell
      .filter((row) => !isTestRow(row) && retry.has(row.accountId) && (Number(row.attempts) || 0) < 1)
      .map((row) => row.id);
    if (retryIds.length > 0) {
      try {
        await store.bumpQueuedPushes(retryIds);
        for (const id of retryIds) kept.add(id);
      } catch {
        /* the rows are cleared below, exactly as before the retry existed */
      }
    }
  }
  started.retried = new Set(
    tell.filter((row) => kept.has(row.id)).map((row) => row.accountId),
  ).size;

  await store
    .clearQueuedPushes?.([
      ...tell.map((row) => row.id).filter((id) => !kept.has(id)),
      ...dropIds,
    ])
    .catch(() => undefined);
  return started;
}

/**
 * One message per account, built from the last entry of that account. Shared by
 * the league news, so a second entry for an account never sends twice.
 */
async function notifyOnePerAccount(store, items, build, config, options = {}) {
  if (!config?.publicKey || !config?.privateJwk || !config?.subject) {
    return { sent: 0, failed: 0, gone: 0 };
  }
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return { sent: 0, failed: 0, gone: 0 };
  const now = Number(options.now) || Date.now();
  const byAccount = new Map();
  for (const item of list) {
    if (item?.accountId) byAccount.set(item.accountId, item);
  }
  const total = { sent: 0, failed: 0, gone: 0 };
  for (const [accountId, item] of byAccount) {
    const result = await deliver(
      store,
      accountId,
      (lang) => build(item, now, lang),
      config,
      options,
      now,
    );
    total.sent += result.sent;
    total.failed += result.failed;
    total.gone += result.gone;
  }
  return total;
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
      xp: 0,
      causes: [],
      bets: [],
    };
    if (ticket.betId) counts.bets.push(ticket.betId);
    if (ticket.status === 'won') {
      counts.won += 1;
      counts.payout += Number(ticket.payout) || 0;
    } else if (ticket.status === 'void') {
      counts.voided += 1;
      counts.refund += Number(ticket.refund) || 0;
      if (ticket.reason) counts.causes.push(ticket.reason);
    } else counts.lost += 1;
    counts.xp += Number(ticket.xp) || 0;
    perAccount.set(ticket.accountId, counts);
  }

  const total = { sent: 0, failed: 0, gone: 0 };
  for (const [accountId, counts] of perAccount) {
    const result = await deliver(
      store,
      accountId,
      (lang) => messageFor(counts, now, lang),
      config,
      options,
      now,
    );
    total.sent += result.sent;
    total.failed += result.failed;
    total.gone += result.gone;
  }
  return total;
}

/**
 * The push message summarising a player's finished week: XP, division change,
 * prize and rank. One tap opens the ranking.
 */
export function messageForWeeklyRecap(recap, now = Date.now(), lang = 'pt') {
  const xp = Number(recap?.weeklyXp) || 0;
  const oldDiv = Number(recap?.oldDivision) || 1;
  const newDiv = Number(recap?.newDivision) || oldDiv;
  const prize = Number(recap?.prizePoints) || 0;
  const rank = recap?.rank;
  const en = lang === 'en';
  const change = en
    ? newDiv < oldDiv
      ? `You went up to division ${newDiv}.`
      : newDiv > oldDiv
        ? `You went down to division ${newDiv}.`
        : `You stayed in division ${newDiv}.`
    : newDiv < oldDiv
      ? `Subiste para a ${newDiv}ª divisão.`
      : newDiv > oldDiv
        ? `Desciste para a ${newDiv}ª divisão.`
        : `Mantiveste a ${newDiv}ª divisão.`;
  const parts = [
    en ? `${xpText(xp, 'en')} XP this week.` : `${xpText(xp)} XP esta semana.`,
    change,
  ];
  if (prize > 0) parts.push(en ? `+${prize} pts prize.` : `+${prize} pts de prémio.`);
  if (rank) parts.push(en ? `#${rank} in the division.` : `#${rank} na divisão.`);
  return {
    title: en ? 'Weekly summary' : 'Resumo da semana',
    body: en ? `${parts.join(' ')} Tap to see the leaderboard.` : `${parts.join(' ')} Toca para ver o ranking.`,
    url: '/',
    tag: `betbet-recap-${recap?.accountId ?? ''}`,
  };
}

/**
 * The push message for the promotion / relegation warning sent on the Sunday
 * before the close: where the player stands and how long is left. One tap opens
 * the ranking.
 */
export function messageForLeagueWarning(warning, _now, lang = 'pt') {
  const division = Number(warning?.division) || 1;
  const gap = Number(warning?.gap) || 0;
  const en = lang === 'en';
  if (warning?.kind === 'promotion') {
    const where = en
      ? gap > 0
        ? `You are ${xpText(gap, 'en')} XP above the last promotion place in division ${division}.`
        : `You are in the last promotion place in division ${division}: the tie-break decides.`
      : gap > 0
        ? `Estás ${xpText(gap)} XP acima do último lugar de subida da ${division}ª divisão.`
        : `Estás no último lugar de subida da ${division}ª divisão: o desempate decide.`;
    return {
      title: en ? 'In the promotion zone' : 'Em zona de promoção',
      body: en
        ? `${where} The close is Sunday at 23:59. Tap to see the leaderboard.`
        : `${where} O fecho é domingo às 23:59. Toca para ver o ranking.`,
      url: '/',
      tag: `betbet-promo-${warning?.accountId ?? ''}`,
    };
  }
  if (warning?.inactive) {
    return {
      title: en ? 'You will go down a division' : 'Vais descer de divisão',
      body: en
        ? `No settled tickets this week: you go down from division ${division}. Tap to see the leaderboard.`
        : `Sem bilhetes fechados esta semana: desces da ${division}ª divisão. Toca para ver o ranking.`,
      url: '/',
      tag: `betbet-rel-${warning?.accountId ?? ''}`,
    };
  }
  const where = en
    ? gap > 0
      ? `You need ${xpText(gap, 'en')} XP more to leave the relegation zone in division ${division}.`
      : `You are tied with the last safe place in division ${division}: the tie-break decides.`
    : gap > 0
      ? `Faltam ${xpText(gap)} XP para saíres da zona de descida da ${division}ª divisão.`
      : `Estás empatado com o último lugar seguro da ${division}ª divisão: o desempate decide.`;
  return {
    title: en ? 'At risk of relegation' : 'Em risco de despromoção',
    body: en
      ? `${where} The close is Sunday at 23:59. Tap to see the leaderboard.`
      : `${where} O fecho é domingo às 23:59. Toca para ver o ranking.`,
    url: '/',
    tag: `betbet-rel-${warning?.accountId ?? ''}`,
  };
}

/**
 * The Friday warning for an inactive player at the bottom with a possible
 * descent: how many places go down and that one ticket is enough to leave
 * inactivity. One tap opens the ranking.
 */
export function messageForInactiveWarning(warning, _now, lang = 'pt') {
  const division = Number(warning?.division) || 1;
  const places = Math.max(1, Number(warning?.places) || 1);
  const en = lang === 'en';
  const descent = en
    ? places === 1
      ? '1 place goes down'
      : `${places} places go down`
    : places === 1
      ? 'desce 1 lugar'
      : `descem ${places} lugares`;
  return {
    title: en ? 'You can go down a division' : 'Podes descer de divisão',
    body: en
      ? `No settled tickets this week: you are at the bottom of division ${division} and ${descent}. One settled ticket is enough to leave inactivity. Tap to see the leaderboard.`
      : `Não fechaste nenhum bilhete esta semana: estás no fundo da ${division}ª divisão e ${descent}. Basta fechar um bilhete para saíres da inatividade. Toca para ver o ranking.`,
    url: '/',
    tag: `betbet-rel-${warning?.accountId ?? ''}`,
  };
}

/**
 * Sends a mid-week promotion / relegation warning to every player in the zone.
 * Best effort: a phone that cannot be reached never costs the tick.
 */
export async function notifyLeagueWarnings(store, warnings, config, options = {}) {
  return notifyOnePerAccount(store, warnings, messageForLeagueWarning, config, options);
}

/** Sends the Friday inactivity warning to the inactive players at risk. */
export async function notifyInactiveWarnings(store, warnings, config, options = {}) {
  return notifyOnePerAccount(store, warnings, messageForInactiveWarning, config, options);
}

/**
 * Sends the weekly recap to every player who played that week.
 * Best effort: a phone that cannot be reached never costs a finalization.
 */
export async function notifyWeeklyRecap(store, recaps, config, options = {}) {
  return notifyOnePerAccount(store, recaps, messageForWeeklyRecap, config, options);
}

/** The push for tickets the server validated later, without a new phone sync. */
export function messageForValidation(item, _now, lang = 'pt') {
  const resolved = Math.max(0, Number(item?.resolved) || 0);
  const refused = Math.max(0, Number(item?.refused) || 0);
  const approved = Math.max(0, resolved - refused);
  const en = lang === 'en';
  const parts = [];
  if (approved > 0) parts.push(en ? `${approved} ticket(s) validated.` : `${approved} bilhete(s) validado(s).`);
  if (refused > 0)
    parts.push(
      en ? `${refused} ticket(s) failed validation.` : `${refused} bilhete(s) não passaram a validação.`,
    );
  return {
    title: en
      ? approved > 0
        ? 'Tickets validated'
        : 'Tickets refused'
      : approved > 0
        ? 'Bilhetes validados'
        : 'Bilhetes recusados',
    body: en ? `${parts.join(' ')} Tap to open the app.` : `${parts.join(' ')} Toca para abrir a app.`,
    url: '/',
    tag: `betbet-validation-${item?.accountId ?? ''}`,
  };
}

/** Tells the phone that a deferred validation pass reached a verdict. */
export async function notifyValidation(store, items, config, options = {}) {
  return notifyOnePerAccount(store, items, messageForValidation, config, options);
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
