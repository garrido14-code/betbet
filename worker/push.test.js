import { describe, expect, it } from 'vitest';
import { handleApi, memoryStore } from './api.js';
import {
  b64u,
  encryptPayload,
  flushMorning,
  KICKOFF_SOON_MS,
  messageFor,
  messageForKickoff,
  messageForWeeklyRecap,
  messageForLeagueWarning,
  messageForInactiveWarning,
  notifyKickoffs,
  notifyLeagueWarnings,
  notifyInactiveWarnings,
  messageForMorning,
  messageForOpenVoid,
  notifyWeeklyRecap,
  notifyOpenVoids,
  notifySettled,
  queueForMorning,
  quietHours,
  vapidToken,
} from './push.js';

const enc = new TextEncoder();

function fromB64u(text) {
  const normal = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normal + '='.repeat((4 - (normal.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function hkdf(ikm, salt, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** The receiving browser: its own key pair, the auth secret and a decoder. */
async function receiver() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    privateKey: pair.privateKey,
    p256dh: b64u(publicRaw),
    publicRaw,
    auth: b64u(auth),
    authRaw: auth,
  };
}

/** Reads an aes128gcm body exactly as a browser would (RFC 8188 / 8291). */
async function decrypt(body, side) {
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
  const keyLength = body[20];
  const senderPublic = body.slice(21, 21 + keyLength);
  const cipher = body.slice(21 + keyLength);

  const senderKey = await crypto.subtle.importKey(
    'raw',
    senderPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: senderKey }, side.privateKey, 256),
  );
  const ikm = await hkdf(shared, side.authRaw, concat(enc.encode('WebPush: info\0'), side.publicRaw, senderPublic), 32);
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aes, cipher));
  return { recordSize, keyLength, payload: plain.slice(0, -1), delimiter: plain.at(-1) };
}

async function vapidConfig() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['verify'],
  );
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey));
  return {
    config: { publicKey: b64u(raw), subject: 'https://betbet.example', privateJwk: jwk },
    publicKey,
  };
}

describe('encryptPayload', () => {
  it('produces an aes128gcm record the browser can open', async () => {
    const side = await receiver();
    const body = await encryptPayload(JSON.stringify({ title: 'Bilhete ganho' }), side.p256dh, side.auth);
    const opened = await decrypt(body, side);

    expect(opened.recordSize).toBe(4096);
    expect(opened.keyLength).toBe(65);
    expect(opened.delimiter).toBe(2);
    expect(JSON.parse(new TextDecoder().decode(opened.payload))).toEqual({ title: 'Bilhete ganho' });
  });

  it('refuses a malformed subscription instead of sending garbage', async () => {
    const side = await receiver();
    await expect(encryptPayload('{}', side.p256dh, 'AAAA')).rejects.toThrow('auth');
  });
});

describe('vapidToken', () => {
  it('is an ES256 JWT the push service can verify', async () => {
    const { config, publicKey } = await vapidConfig();
    const claims = { aud: 'https://push.example', exp: Math.floor(Date.now() / 1000) + 3600, sub: config.subject };
    const token = await vapidToken(claims, config.privateJwk);
    const [header, body, signature] = token.split('.');

    expect(JSON.parse(atob(header.replace(/-/g, '+').replace(/_/g, '/')))).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')))).toEqual(claims);
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      fromB64u(signature),
      enc.encode(`${header}.${body}`),
    );
    expect(valid).toBe(true);
  });
});

describe('messageFor', () => {
  // A winter evening in Lisbon, so the clock below reads the same as UTC.
  const at = Date.UTC(2026, 10, 14, 22, 13);

  it('says what one ticket did', () => {
    expect(messageFor({ won: 1, lost: 0, voided: 0 }, at).title).toBe('Bilhete ganho');
    expect(messageFor({ won: 0, lost: 1, voided: 0 }, at).title).toBe('Bilhete perdido');
    expect(messageFor({ won: 0, lost: 0, voided: 1 }, at).title).toBe('Bilhete devolvido');
  });

  it('says what a win paid, and the minute it was confirmed', () => {
    expect(messageFor({ won: 1, payout: 45 }, at).body).toBe(
      '1 ganho · +45 pts. Confirmado às 22:13. Toca para ver o resultado.',
    );
  });

  it('shows the XP earned when a ticket won', () => {
    // Two decimals and a comma, the way the app writes XP.
    expect(messageFor({ won: 1, payout: 45, xp: 1.8 }, at).body).toBe(
      '1 ganho · +45 pts · +1,80 XP. Confirmado às 22:13. Toca para ver o resultado.',
    );
    expect(messageFor({ won: 1, payout: 18, xp: 2 }, at).body).toContain('+2,00 XP');
    // No XP earned (lost/void) adds nothing.
    expect(messageFor({ won: 0, lost: 1, xp: 0 }, at).body).not.toContain('XP');
    // A ticket the bank no longer explains still says it won, without a value.
    expect(messageFor({ won: 1 }, at).body).toBe(
      '1 ganho. Confirmado às 22:13. Toca para ver o resultado.',
    );
  });

  it('shows the XP a lost ticket costs under the profit rule', () => {
    expect(messageFor({ won: 0, lost: 1, xp: -2 }, at).body).toContain('-2,00 XP');
  });

  it('reads the clock in Lisbon, summer hour included', () => {
    expect(messageFor({ won: 1 }, Date.UTC(2026, 6, 1, 12, 0)).body).toContain('Confirmado às 13:00.');
  });

  it('says why a ticket came back, with the points it gave back', () => {
    // The same sentence the app shows in its toast and its history: a refunded
    // ticket is never just "annulled" here.
    const message = messageFor({ won: 0, lost: 0, voided: 1, refund: 10, causes: ['late'] }, at);
    expect(message.title).toBe('Bilhete devolvido');
    expect(message.body).toContain('Devolvida: chegou depois do apito · +10 pts');
  });

  it('names the refund beside the wins it shares the notification with', () => {
    const message = messageFor({ won: 2, lost: 0, voided: 1, refund: 5, causes: ['postponed'] }, at);
    expect(message.title).toBe('3 bilhetes resolvidos');
    expect(message.body).toContain('2 ganhos');
    expect(message.body).toContain('Devolvida: o jogo foi adiado · +5 pts');
  });

  it('groups refunds by cause, and falls back when they differ', () => {
    expect(
      messageFor({ won: 0, lost: 0, voided: 2, refund: 20, causes: ['late', 'late'] }, at),
    ).toMatchObject({
      title: '2 bilhetes devolvidos',
      body: 'Devolvidas: chegou depois do apito · +20 pts. Confirmado às 22:13. Toca para ver o resultado.',
    });
    expect(
      messageFor({ won: 0, lost: 0, voided: 2, refund: 20, causes: ['late', 'missing'] }, at).body,
    ).toContain('2 apostas devolvidas · +20 pts');
    // A ticket indexed before the stake was known still says why, without points.
    expect(messageFor({ won: 0, lost: 0, voided: 1, causes: [] }, at).body).toBe(
      'Devolvida: a perna não contou. Confirmado às 22:13. Toca para ver o resultado.',
    );
  });

  it('opens the ticket it names when the message is about one', () => {
    const message = messageFor({ won: 1, payout: 45, bets: ['m-7'] }, at);
    expect(message.url).toBe('/?bet=m-7');
    expect(message.tag).toBe('betbet-bet-m-7');
  });

  it('sends a summary to the app itself, since one tap cannot open several', () => {
    const message = messageFor({ won: 2, bets: ['a', 'b'] }, at);
    expect(message.url).toBe('/');
    expect(message.tag).toBe(`betbet-${Math.floor(at / 60000)}`);
  });

  it('summarises a busy night in one line', () => {
    const message = messageFor({ won: 2, lost: 1, voided: 0 }, at);
    expect(message.title).toBe('3 bilhetes resolvidos');
    expect(message.body).toContain('2 ganhos');
    expect(message.body).toContain('1 perdido');
  });
});

describe('quiet hours', () => {
  it('is silent from 23:30 to 08:00, Lisbon time', () => {
    // Winter: Lisbon runs on UTC.
    expect(quietHours(Date.UTC(2026, 10, 14, 23, 29))).toBe(false);
    expect(quietHours(Date.UTC(2026, 10, 14, 23, 30))).toBe(true);
    expect(quietHours(Date.UTC(2026, 10, 15, 2, 0))).toBe(true);
    expect(quietHours(Date.UTC(2026, 10, 15, 7, 59))).toBe(true);
    expect(quietHours(Date.UTC(2026, 10, 15, 8, 0))).toBe(false);
    expect(quietHours(Date.UTC(2026, 10, 15, 22, 0))).toBe(false);
  });

  it('keeps the same wall clock in summer, when Lisbon is an hour ahead', () => {
    expect(quietHours(Date.UTC(2026, 6, 1, 22, 29))).toBe(false); // 23:29 in Lisbon
    expect(quietHours(Date.UTC(2026, 6, 1, 22, 30))).toBe(true); // 23:30
    expect(quietHours(Date.UTC(2026, 6, 2, 6, 59))).toBe(true); // 07:59
    expect(quietHours(Date.UTC(2026, 6, 2, 7, 0))).toBe(false); // 08:00
  });
});

describe('messageForMorning', () => {
  it('tells a whole night in one line', () => {
    const message = messageForMorning(
      {
        counts: { won: 2, payout: 64, lost: 0, voided: 1, refund: 10, causes: ['late'] },
        tickets: [{ odds: 2.1 }],
      },
      1,
    );
    expect(message).toEqual({
      title: 'Resumo da noite',
      body: 'Durante a noite: 2 ganhos · +64 pts · Devolvida: chegou depois do apito · +10 pts · 1 múltipla ficou com odd 2.10. Toca para ver o resultado.',
      url: '/',
      tag: 'betbet-morning',
    });
  });

  it('counts several re-priced multiples without listing every odd', () => {
    const message = messageForMorning(
      { counts: { won: 1, payout: 20 }, tickets: [{ odds: 2.1 }, { odds: 1.4 }] },
      1,
    );
    expect(message.body).toContain('1 ganho · +20 pts');
    expect(message.body).toContain('2 múltiplas ficaram com odd nova');
  });
});

describe('queueForMorning', () => {
  it('keeps one row per ticket, tagged with what it is', async () => {
    const rows = [];
    const store = {
      async queuePush(accountId, kind, data, at) {
        rows.push({ accountId, kind, data: JSON.parse(data), at });
      },
    };

    await queueForMorning(
      store,
      {
        closed: [{ accountId: 'a', betId: 'b1', status: 'won', payout: 45 }],
        openVoids: [{ accountId: 'a', betId: 'm-1', odds: 3.4, cause: 'postponed' }],
      },
      1_700_000_000_000,
    );

    expect(rows).toEqual([
      { accountId: 'a', kind: 'settled', data: { accountId: 'a', betId: 'b1', status: 'won', payout: 45 }, at: 1_700_000_000_000 },
      {
        accountId: 'a',
        kind: 'open-void',
        data: { accountId: 'a', betId: 'm-1', odds: 3.4, cause: 'postponed' },
        at: 1_700_000_000_000,
      },
    ]);
  });

  it('marks a rehearsal row, so a real morning can throw it away', async () => {
    const kinds = [];
    const store = {
      async queuePush(accountId, kind) {
        kinds.push(kind);
      },
    };

    await queueForMorning(
      store,
      {
        test: true,
        closed: [{ accountId: 'a', betId: 'b1', status: 'won' }],
        openVoids: [{ accountId: 'a', betId: 'm-1', odds: 2 }],
      },
      1,
    );

    expect(kinds).toEqual(['test-settled', 'test-open-void']);
  });
});

describe('flushMorning', () => {
  it('sends one summary per player and drops what it read', async () => {
    const side = await receiver();
    const { config } = await vapidConfig();
    const cleared = [];
    const store = {
      async queuedPushes() {
        return [
          { id: 1, accountId: 'a', kind: 'settled', data: JSON.stringify({ status: 'won', payout: 45, betId: 'b1' }), at: 1 },
          { id: 2, accountId: 'a', kind: 'settled', data: JSON.stringify({ status: 'lost', betId: 'b2' }), at: 2 },
          { id: 3, accountId: 'a', kind: 'open-void', data: JSON.stringify({ betId: 'm-1', odds: 2.1 }), at: 3 },
        ];
      },
      async clearQueuedPushes(ids) {
        cleared.push(ids);
      },
      async pushSubsFor() {
        return [{ endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth }];
      },
      async deletePushSub() {},
    };
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push({ url, body: init.body });
      return new Response(null, { status: 201 });
    };

    const result = await flushMorning(store, config, { fetch: fetchImpl, now: 1_700_000_000_000 });

    expect(result).toEqual({ sent: 1, failed: 0, gone: 0, accounts: 1, retried: 0 });
    expect(cleared).toEqual([[1, 2, 3]]);
    const opened = await decrypt(sent[0].body, side);
    const message = JSON.parse(new TextDecoder().decode(opened.payload));
    expect(message.title).toBe('Resumo da noite');
    expect(message.body).toContain('1 ganho · +45 pts');
    expect(message.body).toContain('1 perdido');
    expect(message.body).toContain('1 múltipla ficou com odd 2.10');
  });

  it('tells a ticket once when its night ended with it closed', async () => {
    const side = await receiver();
    const { config } = await vapidConfig();
    const store = {
      async queuedPushes() {
        return [
          // The leg was annulled early in the night, then the ticket died.
          { id: 1, accountId: 'a', kind: 'open-void', data: JSON.stringify({ betId: 'm-1', odds: 2.4 }), at: 1 },
          { id: 2, accountId: 'a', kind: 'settled', data: JSON.stringify({ betId: 'm-1', status: 'lost' }), at: 2 },
        ];
      },
      async clearQueuedPushes() {},
      async pushSubsFor() {
        return [{ endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth }];
      },
      async deletePushSub() {},
    };
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push({ url, body: init.body });
      return new Response(null, { status: 201 });
    };

    await flushMorning(store, config, { fetch: fetchImpl, now: 1_700_000_000_000 });

    const message = JSON.parse(new TextDecoder().decode((await decrypt(sent[0].body, side)).payload));
    expect(message.body).toContain('1 perdido');
    expect(message.body).not.toContain('odd');
  });

  it('does nothing without keys or without anything kept', async () => {
    const silent = { sent: 0, failed: 0, gone: 0, accounts: 0, retried: 0 };
    expect(await flushMorning({}, null)).toEqual(silent);
    const store = { async queuedPushes() { return []; } };
    const { config } = await vapidConfig();
    expect(await flushMorning(store, config)).toEqual(silent);
  });
});

/**
 * The phone's own rehearsal: two taps, no clock. The first must stay silent,
 * the second must land as a single notification.
 */
describe('POST /push/test', () => {
  function send(store, path, { body, token, options, method = 'POST' } = {}) {
    const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.11' };
    if (token) headers.authorization = `Bearer ${token}`;
    return handleApi(
      new Request(`https://betbet.test/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      store,
      options,
    );
  }

  async function player(store, nickname) {
    const response = await send(store, '/register', {
      body: { name: 'Teste', nickname, pin: '1234', payload: null },
    });
    return response.json();
  }

  it('needs a session', async () => {
    const store = memoryStore();
    const { config } = await vapidConfig();
    const response = await send(store, '/push/test', { body: { step: 'queue' }, options: { push: config } });
    expect(response.status).toBe(401);
  });

  it('keeps the samples silently, then tells them in one message', async () => {
    const store = memoryStore();
    const ana = await player(store, 'ana-teste');
    const side = await receiver();
    await store.savePushSub(
      ana.accountId,
      { endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth },
      Date.now(),
    );
    const { config } = await vapidConfig();
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push({ url, body: init.body });
      return new Response(null, { status: 201 });
    };
    const options = { push: config, fetch: fetchImpl };

    const kept = await (await send(store, '/push/test', { token: ana.token, body: { step: 'queue' }, options })).json();
    expect(kept).toMatchObject({ ok: true, step: 'queue', queued: 3 });
    expect(sent).toHaveLength(0);
    expect((await store.queuedPushes(10)).map((row) => row.kind)).toEqual([
      'test-settled',
      'test-settled',
      'test-open-void',
    ]);

    const flushed = await (await send(store, '/push/test', { token: ana.token, body: { step: 'flush' }, options })).json();
    expect(flushed).toMatchObject({ ok: true, step: 'flush', sent: 1, failed: 0, gone: 0 });
    expect(sent).toHaveLength(1);

    const message = JSON.parse(new TextDecoder().decode((await decrypt(sent[0].body, side)).payload));
    expect(message.title).toBe('Resumo da noite');
    expect(message.body).toContain('1 ganho · +42 pts');
    expect(message.body).toContain('1 perdido');
    expect(message.body).toContain('1 múltipla ficou com odd 3.40');
    expect(await store.queuedPushes(10)).toEqual([]);
  });

  it('leaves the real night alone, and the real morning throws the samples away', async () => {
    const store = memoryStore();
    const ana = await player(store, 'ana-teste');
    const bia = await player(store, 'bia-teste');
    const { config } = await vapidConfig();
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push({ url, body: init.body });
      return new Response(null, { status: 201 });
    };
    const options = { push: config, fetch: fetchImpl };

    // Ana rehearses; Bia really has a ticket waiting for the morning.
    await (await send(store, '/push/test', { token: ana.token, body: { step: 'queue' }, options })).json();
    await queueForMorning(
      store,
      { closed: [{ accountId: bia.accountId, betId: 'b-real', status: 'won', payout: 7 }] },
      Date.now(),
    );

    // 08:00: Bia's win is told, Ana's samples are dropped and nobody is woken by
    // a rehearsal that was never sent.
    const morning = await flushMorning(store, config, { fetch: fetchImpl, now: Date.now() });
    expect(morning.accounts).toBe(1);
    expect(await store.queuedPushes(10)).toEqual([]);

    // A rehearsal flush spends only the samples, never a real row.
    await (await send(store, '/push/test', { token: ana.token, body: { step: 'queue' }, options })).json();
    await queueForMorning(
      store,
      { closed: [{ accountId: bia.accountId, betId: 'b-real-2', status: 'lost' }] },
      Date.now(),
    );
    const rehearsal = await (await send(store, '/push/test', { token: ana.token, body: { step: 'flush' }, options })).json();
    expect(rehearsal).toMatchObject({ step: 'flush', accounts: 1 });
    const left = await store.queuedPushes(10);
    expect(left.map((row) => [row.accountId, row.kind])).toEqual([[bia.accountId, 'settled']]);
  });

  it('says back whether the last send arrived, and how many phones there are', async () => {
    const store = memoryStore();
    const ana = await player(store, 'ana-estado');
    const bia = await player(store, 'bia-estado');
    const side = await receiver();
    await store.savePushSub(
      ana.accountId,
      { endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth },
      Date.now(),
    );
    const { config } = await vapidConfig();
    const options = { push: config, fetch: async () => new Response(null, { status: 201 }) };

    const before = await (await send(store, '/push/status', { token: ana.token, method: 'GET' })).json();
    expect(before).toEqual({ devices: 1, lastAttemptAt: null, lastStatus: null, failures: 0 });

    await (await send(store, '/push/test', { token: ana.token, body: { step: 'queue' }, options })).json();
    const flushed = await (
      await send(store, '/push/test', { token: ana.token, body: { step: 'flush' }, options })
    ).json();
    expect(flushed).toMatchObject({ step: 'flush', sent: 1, failed: 0, retried: 0 });

    const after = await (await send(store, '/push/status', { token: ana.token, method: 'GET' })).json();
    expect(after).toMatchObject({ devices: 1, lastStatus: 'sent', failures: 0 });
    expect(after.lastAttemptAt).toBeGreaterThan(0);

    // Another player's phone is never counted, and the route needs a session.
    expect(await (await send(store, '/push/status', { token: bia.token, method: 'GET' })).json()).toEqual({
      devices: 0,
      lastAttemptAt: null,
      lastStatus: null,
      failures: 0,
    });
    expect((await send(store, '/push/status', { method: 'GET' })).status).toBe(401);
  });

  it('keeps a summary that reached no phone for one more sweep, then lets it go', async () => {
    const store = memoryStore();
    const ana = await player(store, 'ana-repeticao');
    const side = await receiver();
    await store.savePushSub(
      ana.accountId,
      { endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth },
      Date.now(),
    );
    const { config } = await vapidConfig();
    const now = Date.now();
    await queueForMorning(
      store,
      { closed: [{ accountId: ana.accountId, betId: 'b-noite', status: 'won', payout: 5 }] },
      now,
    );

    // The push service is down: nothing reached the phone, so the night waits.
    const down = async () => new Response(null, { status: 503 });
    const first = await flushMorning(store, config, { fetch: down, now });
    expect(first).toMatchObject({ sent: 0, failed: 1, retried: 1 });
    expect((await store.queuedPushes(10)).map((row) => [row.kind, row.attempts])).toEqual([
      ['settled', 1],
    ]);
    expect(await store.pushSubStats(ana.accountId)).toMatchObject({ lastStatus: 'failed', failures: 1 });

    // The next sweep is the retry: the same night, one notification, row gone.
    const up = async () => new Response(null, { status: 201 });
    const second = await flushMorning(store, config, { fetch: up, now: now + 60_000 });
    expect(second).toMatchObject({ sent: 1, failed: 0, retried: 0 });
    expect(await store.queuedPushes(10)).toEqual([]);
    expect(await store.pushSubStats(ana.accountId)).toMatchObject({ lastStatus: 'sent', failures: 0 });
  });

  it('drops the night after a second failed sweep instead of keeping it forever', async () => {
    const store = memoryStore();
    const ana = await player(store, 'ana-duas-falhas');
    const side = await receiver();
    await store.savePushSub(
      ana.accountId,
      { endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth },
      Date.now(),
    );
    const { config } = await vapidConfig();
    await queueForMorning(
      store,
      { closed: [{ accountId: ana.accountId, betId: 'b-noite', status: 'lost' }] },
      Date.now(),
    );
    const down = async () => new Response(null, { status: 500 });

    expect(await flushMorning(store, config, { fetch: down, now: Date.now() })).toMatchObject({ retried: 1 });
    expect(await flushMorning(store, config, { fetch: down, now: Date.now() })).toMatchObject({ retried: 0 });
    expect(await store.queuedPushes(10)).toEqual([]);
    expect(await store.pushSubStats(ana.accountId)).toMatchObject({ failures: 2 });
  });

  it('never repeats a night that reached one of the phones', async () => {
    const store = memoryStore();
    const ana = await player(store, 'ana-dois-telem');
    const side = await receiver();
    for (const endpoint of ['https://push.example/ok', 'https://push.example/down']) {
      await store.savePushSub(ana.accountId, { endpoint, p256dh: side.p256dh, auth: side.auth }, Date.now());
    }
    const { config } = await vapidConfig();
    await queueForMorning(
      store,
      { closed: [{ accountId: ana.accountId, betId: 'b-noite', status: 'won', payout: 9 }] },
      Date.now(),
    );

    const fetchImpl = async (url) =>
      new Response(null, { status: String(url).endsWith('/ok') ? 201 : 503 });
    const result = await flushMorning(store, config, { fetch: fetchImpl, now: Date.now() });
    expect(result).toMatchObject({ sent: 1, failed: 1, retried: 0 });
    expect(await store.queuedPushes(10)).toEqual([]);
  });

  it('does not keep a rehearsal that failed: a sample is never retried', async () => {
    const store = memoryStore();
    const ana = await player(store, 'ana-ensaio-falha');
    const side = await receiver();
    await store.savePushSub(
      ana.accountId,
      { endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth },
      Date.now(),
    );
    const { config } = await vapidConfig();
    const down = async () => new Response(null, { status: 503 });
    const options = { push: config, fetch: down };

    await (await send(store, '/push/test', { token: ana.token, body: { step: 'queue' }, options })).json();
    const flushed = await (
      await send(store, '/push/test', { token: ana.token, body: { step: 'flush' }, options })
    ).json();
    expect(flushed).toMatchObject({ failed: 1, retried: 0 });
    expect(await store.queuedPushes(10)).toEqual([]);
  });
});

describe('messageForOpenVoid', () => {
  it('names the annulled leg and the odds the multiple now pays', () => {
    const message = messageForOpenVoid([{ betId: 'm-1', odds: 3.4, cause: 'postponed' }], 1);
    expect(message).toEqual({
      title: 'Seleção anulada',
      body: 'Perna anulada: o jogo foi adiado. A tua múltipla fica com odd 3.40. Toca para ver o bilhete.',
      url: '/?bet=m-1',
      tag: 'betbet-bet-m-1',
    });
  });

  it('still gives the odds when the server named no cause', () => {
    const message = messageForOpenVoid([{ betId: 'm-2', odds: 2 }], 1);
    expect(message.body).toBe('Perna anulada. A tua múltipla fica com odd 2.00. Toca para ver o bilhete.');
  });

  it('lists the new odds when several tickets changed, and links the app instead of one', () => {
    const message = messageForOpenVoid(
      [
        { betId: 'a', odds: 2.5 },
        { betId: 'b', odds: 1.85 },
      ],
      60_000,
    );
    expect(message.title).toBe('2 seleções anuladas');
    expect(message.body).toContain('2.50, 1.85');
    expect(message.url).toBe('/');
  });
});

describe('notifyOpenVoids', () => {
  it('opens the ticket it names when the multiple loses a leg', async () => {
    const side = await receiver();
    const { config } = await vapidConfig();
    const store = {
      async pushSubsFor() {
        return [{ endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth }];
      },
      async deletePushSub() {},
    };
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push({ url, body: init.body });
      return new Response(null, { status: 201 });
    };

    const result = await notifyOpenVoids(
      store,
      [
        { accountId: 'a', betId: 'm-9', odds: 3.4, cause: 'postponed' },
        // The same ticket told twice is one notification, with the last price.
        { accountId: 'a', betId: 'm-9', odds: 2.1, cause: 'postponed' },
      ],
      config,
      { fetch: fetchImpl, now: 1_700_000_000_000 },
    );

    expect(result).toEqual({ sent: 1, failed: 0, gone: 0 });
    const opened = await decrypt(sent[0].body, side);
    const message = JSON.parse(new TextDecoder().decode(opened.payload));
    expect(message.title).toBe('Seleção anulada');
    expect(message.url).toBe('/?bet=m-9');
    expect(message.body).toContain('odd 2.10');
  });
});

describe('notifySettled', () => {
  it('sends one push per device for a player, and forgets dead subscriptions', async () => {
    const side = await receiver();
    const { config } = await vapidConfig();
    const removed = [];
    const store = {
      async pushSubsFor(accountId) {
        if (accountId !== 'a') return [];
        return [
          { endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth },
          { endpoint: 'https://push.example/gone', p256dh: side.p256dh, auth: side.auth },
        ];
      },
      async deletePushSub(endpoint, accountId) {
        removed.push([endpoint, accountId]);
      },
    };
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push({ url, headers: init.headers, body: init.body });
      return new Response(null, { status: url.endsWith('/gone') ? 410 : 201 });
    };

    const result = await notifySettled(
      store,
      [
        { accountId: 'a', betId: 'b1', status: 'won' },
        { accountId: 'a', betId: 'b2', status: 'lost' },
      ],
      config,
      { fetch: fetchImpl, now: 1_700_000_000_000 },
    );

    expect(result).toEqual({ sent: 1, failed: 0, gone: 1 });
    expect(sent).toHaveLength(2);
    expect(sent[0].headers.authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(sent[0].headers['content-encoding']).toBe('aes128gcm');

    const opened = await decrypt(sent[0].body, side);
    expect(JSON.parse(new TextDecoder().decode(opened.payload)).title).toBe('2 bilhetes resolvidos');
    expect(removed).toEqual([['https://push.example/gone', 'a']]);
  });

  it('tells a refunded ticket with its cause and its points', async () => {
    const side = await receiver();
    const { config } = await vapidConfig();
    const store = { async pushSubsFor() { return [{ endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth }]; }, async deletePushSub() {} };
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push({ url, body: init.body });
      return new Response(null, { status: 201 });
    };

    await notifySettled(
      store,
      [{ accountId: 'a', betId: 'b1', status: 'void', reason: 'late', refund: 10 }],
      config,
      { fetch: fetchImpl, now: 1_700_000_000_000 },
    );

    const opened = await decrypt(sent[0].body, side);
    const message = JSON.parse(new TextDecoder().decode(opened.payload));
    expect(message.title).toBe('Bilhete devolvido');
    expect(message.body).toContain('Devolvida: chegou depois do apito · +10 pts');
  });

  it('includes the XP earned in the decided-ticket notification', async () => {
    const side = await receiver();
    const { config } = await vapidConfig();
    const store = { async pushSubsFor() { return [{ endpoint: 'https://push.example/one', p256dh: side.p256dh, auth: side.auth }]; }, async deletePushSub() {} };
    const sent = [];
    const fetchImpl = async (url, init) => { sent.push({ url, body: init.body }); return new Response(null, { status: 201 }); };
    await notifySettled(
      store,
      [{ accountId: 'a', betId: 'b1', status: 'won', payout: 45, xp: 1.8 }],
      config,
      { fetch: fetchImpl, now: 1_700_000_000_000 },
    );
    const opened = await decrypt(sent[0].body, side);
    const message = JSON.parse(new TextDecoder().decode(opened.payload));
    expect(message.body).toContain('+1,80 XP');
  });

  it('does nothing when the server has no VAPID keys', async () => {
    const store = { async pushSubsFor() { return []; }, async deletePushSub() {} };
    expect(await notifySettled(store, [{ accountId: 'a', betId: 'b', status: 'won' }], null)).toEqual({
      sent: 0,
      failed: 0,
      gone: 0,
    });
  });
});

describe('messageForWeeklyRecap', () => {
  it('promoted with prize', () => {
    const m = messageForWeeklyRecap({ accountId: 'a', weeklyXp: 120, oldDivision: 2, newDivision: 1, prizePoints: 200, rank: 1 });
    expect(m.title).toBe('Resumo da semana');
    expect(m.body).toContain('120,00 XP');
    expect(m.body).toContain('Subiste');
    expect(m.body).toContain('+200 pts');
  });
  it('demoted', () => {
    const m = messageForWeeklyRecap({ accountId: 'a', weeklyXp: 10, oldDivision: 1, newDivision: 2, prizePoints: 0, rank: 9 });
    expect(m.body).toContain('Desciste');
  });
});

describe('notifyWeeklyRecap', () => {
  it('returns zeros without config', async () => {
    const store = memoryStore();
    const r = await notifyWeeklyRecap(store, [{ accountId: 'a', weeklyXp: 5 }], null);
    expect(r).toEqual({ sent: 0, failed: 0, gone: 0 });
  });
  it('returns zeros with empty recaps', async () => {
    const store = memoryStore();
    const r = await notifyWeeklyRecap(store, [], { publicKey: 'k', privateJwk: {}, subject: 's' });
    expect(r).toEqual({ sent: 0, failed: 0, gone: 0 });
  });
});

describe('messageForLeagueWarning', () => {
  it('promotion', () => {
    const m = messageForLeagueWarning({ accountId: 'a', kind: 'promotion', division: 2 });
    expect(m.title).toBe('Em zona de promoção');
    expect(m.body).toContain('2ª divisão');
    expect(m.tag).toBe('betbet-promo-a');
  });
  it('relegation', () => {
    const m = messageForLeagueWarning({ accountId: 'b', kind: 'relegation', division: 1 });
    expect(m.title).toBe('Em risco de despromoção');
    expect(m.body).toContain('1ª divisão');
    expect(m.tag).toBe('betbet-rel-b');
  });
  it('names the margin above the last promotion place', () => {
    const m = messageForLeagueWarning({ accountId: 'a', kind: 'promotion', division: 2, gap: 4.5 });
    expect(m.body).toContain('4,50 XP acima do último lugar de subida');
    expect(m.body).toContain('domingo às 23:59');
  });
  it('names the XP still missing to leave the descent', () => {
    const m = messageForLeagueWarning({ accountId: 'b', kind: 'relegation', division: 1, gap: 2 });
    expect(m.body).toContain('Faltam 2,00 XP para saíres da zona de descida');
    expect(m.body).toContain('domingo às 23:59');
  });
  it('does not promise a way out when the tie decides', () => {
    const m = messageForLeagueWarning({ accountId: 'b', kind: 'relegation', division: 1, gap: 0 });
    expect(m.body).toContain('o desempate decide');
  });
  it('tells an inactive player that they go down', () => {
    const m = messageForLeagueWarning({ accountId: 'b', kind: 'relegation', division: 2, inactive: true });
    expect(m.title).toBe('Vais descer de divisão');
    expect(m.body).toContain('Sem bilhetes fechados esta semana');
    expect(m.body).toContain('2ª divisão');
  });
});

describe('messageForInactiveWarning', () => {
  it('names the places and says one ticket leaves inactivity', () => {
    const m = messageForInactiveWarning({ accountId: 'b', division: 2, places: 4 });
    expect(m.title).toBe('Podes descer de divisão');
    expect(m.body).toContain('fundo da 2ª divisão');
    expect(m.body).toContain('descem 4 lugares');
    expect(m.body).toContain('Basta fechar um bilhete para saíres da inatividade');
    expect(m.tag).toBe('betbet-rel-b');
  });

  it('uses the singular when only one place goes down', () => {
    const m = messageForInactiveWarning({ accountId: 'b', division: 1, places: 1 });
    expect(m.body).toContain('desce 1 lugar');
  });
});

describe('notifyLeagueWarnings', () => {
  it('returns zeros without config', async () => {
    const store = memoryStore();
    const r = await notifyLeagueWarnings(store, [{ accountId: 'a', kind: 'promotion', division: 2 }], null);
    expect(r).toEqual({ sent: 0, failed: 0, gone: 0 });
  });
  it('returns zeros with empty warnings', async () => {
    const store = memoryStore();
    const r = await notifyLeagueWarnings(store, [], { publicKey: 'k', privateJwk: {}, subject: 's' });
    expect(r).toEqual({ sent: 0, failed: 0, gone: 0 });
  });
});

describe('notifyInactiveWarnings', () => {
  it('returns zeros without config or warnings', async () => {
    const store = memoryStore();
    expect(await notifyInactiveWarnings(store, [{ accountId: 'a' }], null)).toEqual({ sent: 0, failed: 0, gone: 0 });
    expect(
      await notifyInactiveWarnings(store, [], { publicKey: 'k', privateJwk: {}, subject: 's' }),
    ).toEqual({ sent: 0, failed: 0, gone: 0 });
  });
});

describe('notifyKickoffs', () => {
  const CONFIG = { publicKey: 'k', subject: 'https://betbet.example', privateJwk: { d: '1', x: '2', y: '3' } };
  // Midday in Lisbon: outside the quiet window.
  const NOON = Date.parse('2026-12-09T12:00:00Z');

  /** A store with one ticket per row of `due`, and no device to send to. */
  function kickoffStore(due) {
    const queue = new Map();
    let seq = 0;
    const store = {
      calls: [],
      pushed: 0,
      queue,
      async dueKickoffs(from, to, limit) {
        store.calls.push({ from, to, limit });
        return due.filter((row) => row.kickoff >= from && row.kickoff <= to);
      },
      async markKickoffWarned(accountId, betId) {
        const row = due.find((item) => item.accountId === accountId && item.betId === betId);
        if (!row || row.warned) return false;
        row.warned = true;
        return true;
      },
      async queuePush(accountId, kind, data, at) {
        seq += 1;
        store.pushed += 1;
        queue.set(seq, { id: seq, accountId, kind, data, at, attempts: 0 });
      },
      async queuedPushes() {
        return [...queue.values()];
      },
      async clearQueuedPushes(ids) {
        for (const id of ids) queue.delete(id);
      },
      async pushSubsFor() {
        return [];
      },
    };
    return store;
  }

  it('asks for the next twenty minutes and warns each ticket once', async () => {
    const store = kickoffStore([{ accountId: 'a', betId: 'b1', kickoff: NOON + 10 * 60_000 }]);

    await notifyKickoffs(store, CONFIG, { now: NOON });
    expect(store.calls[0]).toMatchObject({ from: NOON, to: NOON + KICKOFF_SOON_MS });
    expect(store.pushed).toBe(1);
    // Delivered and cleared in the same run: nothing is kept for the morning.
    expect(store.queue.size).toBe(0);

    // The next sweep five minutes later has nothing left to tell.
    await notifyKickoffs(store, CONFIG, { now: NOON + 5 * 60_000 });
    expect(store.pushed).toBe(1);
  });

  it('stays silent inside the quiet window', async () => {
    const night = Date.parse('2026-12-09T23:45:00Z');
    const store = kickoffStore([{ accountId: 'a', betId: 'b1', kickoff: night + 10 * 60_000 }]);

    await notifyKickoffs(store, CONFIG, { now: night });
    expect(store.calls).toEqual([]);
    expect(store.pushed).toBe(0);
  });

  it('names the minutes and the ticket to open', () => {
    expect(messageForKickoff([{ betId: 'b1', kickoff: NOON + 18 * 60_000 }], NOON)).toMatchObject({
      title: 'O teu bilhete vai começar',
      body: 'Faltam 18 min para o apito inicial. Toca para ver o bilhete.',
      url: '/?bet=b1',
      tag: 'betbet-bet-b1',
    });
    const many = messageForKickoff(
      [
        { betId: 'b1', kickoff: NOON + 5 * 60_000 },
        { betId: 'b2', kickoff: NOON + 15 * 60_000 },
      ],
      NOON,
    );
    expect(many.title).toBe('2 bilhetes vão começar');
    expect(many.body).toContain('5 min');
  });

  it('drops a stale warning instead of counting it as a night', async () => {
    const queue = new Map([[1, { id: 1, accountId: 'a', kind: 'kickoff', data: '{}', at: NOON, attempts: 0 }]]);
    const store = {
      async queuedPushes() {
        return [...queue.values()];
      },
      async clearQueuedPushes(ids) {
        for (const id of ids) queue.delete(id);
      },
      pushSubsFor: async () => [],
    };

    const result = await flushMorning(store, CONFIG, { now: NOON });
    expect(result).toMatchObject({ sent: 0, failed: 0, accounts: 0 });
    expect(queue.size).toBe(0);
  });
});
