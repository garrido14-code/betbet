import { describe, expect, it } from 'vitest';
import {
  b64u,
  encryptPayload,
  messageFor,
  messageForOpenVoid,
  notifyOpenVoids,
  notifySettled,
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
    // A ticket the bank no longer explains still says it won, without a value.
    expect(messageFor({ won: 1 }, at).body).toBe(
      '1 ganho. Confirmado às 22:13. Toca para ver o resultado.',
    );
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

  it('does nothing when the server has no VAPID keys', async () => {
    const store = { async pushSubsFor() { return []; }, async deletePushSub() {} };
    expect(await notifySettled(store, [{ accountId: 'a', betId: 'b', status: 'won' }], null)).toEqual({
      sent: 0,
      failed: 0,
      gone: 0,
    });
  });
});
