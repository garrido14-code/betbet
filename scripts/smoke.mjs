#!/usr/bin/env node
/**
 * Smoke test de produção: prova que o site publicado serve o build que diz
 * servir e que a API regista, lê, apaga e recusa uma sessão morta.
 *
 *   npm run smoke
 *   SMOKE_BASE=http://127.0.0.1:8787 npm run smoke
 *   SMOKE_ADMIN_TOKEN=… npm run smoke      # pede também uma varredura ao árbitro
 *
 * A conta descartável que cria é apagada antes de sair, mesmo quando um passo
 * falha. Só toca em rotas que qualquer visitante pode usar.
 */

const BASE = (process.env.SMOKE_BASE ?? 'https://betbet-1hilb9.freebuff.site').replace(/\/+$/, '');
const ADMIN_TOKEN = (process.env.SMOKE_ADMIN_TOKEN ?? '').trim();
const TIMEOUT_MS = 15_000;

let failures = 0;

function record(name, ok, detail = '') {
  if (!ok) failures += 1;
  const mark = ok ? '\u001b[32m✓\u001b[0m' : '\u001b[31m✗\u001b[0m';
  console.log(`${mark} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function request(path, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(`${BASE}${path}`, { redirect: 'manual', ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function json(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** The published HTML must point at a bundle that is actually there. */
async function checkSite() {
  const home = await request('/');
  const html = await home.text();
  record('site responde', home.ok, `HTTP ${home.status}`);
  record('HTML é a app', html.includes('id="root"') && html.includes('BetBet'));

  const js = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  const css = html.match(/href="(\/assets\/[^"]+\.css)"/)?.[1];
  record('HTML aponta para o build', Boolean(js && css), js ? js.split('/').pop() : 'sem bundle');

  for (const [label, path, type] of [
    ['bundle', js, /javascript/],
    ['estilos', css, /css/],
  ]) {
    if (!path) continue;
    const asset = await request(path);
    const body = await asset.text();
    const contentType = asset.headers.get('content-type') ?? '';
    record(
      `${label} serve`,
      asset.ok && body.length > 500 && type.test(contentType),
      `${body.length} B · ${contentType || 'sem content-type'}`,
    );
  }

  const manifest = await request('/manifest.webmanifest');
  const pwa = await json(manifest);
  record('manifesto PWA', manifest.ok && Boolean(pwa?.name), pwa?.name ?? 'inválido');
}

/** The API must answer, guard the ranking and survive a full account cycle. */
async function checkApi() {
  const anonymous = await request('/api/leaderboard');
  record('ranking exige sessão', anonymous.status === 401, `HTTP ${anonymous.status}`);

  const tick = await request('/api/tick');
  const tickBody = await json(tick);
  record(
    'tick sem token é recusado',
    tick.status === 401 && typeof tickBody?.error === 'string',
    `HTTP ${tick.status}`,
  );

  const pushKey = await json(await request('/api/push/key'));
  record('chave VAPID publicada', typeof pushKey?.key === 'string' && pushKey.key.length > 80, `${pushKey?.key?.length ?? 0} chars`);

  const beatRes = await request('/api/heartbeat');
  const beat = await json(beatRes);
  const swept = beat && (beat.lastSweepAt === null || typeof beat.lastSweepAt === 'number');
  const minutes = beat?.lastSweepAt ? Math.round((Date.now() - beat.lastSweepAt) / 60000) : null;
  record(
    'heartbeat do árbitro',
    Boolean(beatRes.ok && swept),
    minutes === null ? 'nunca varreu' : `última varredura há ${minutes} min`,
  );
  if (minutes !== null && minutes > 30) {
    console.log(`   aviso: sem varredura há ${minutes} min — normal sem tráfego, suspeito com ele`);
  }

  const nickname = `smoke${Math.random().toString(36).slice(2, 7)}`;
  let token = '';
  try {
    const created = await request('/api/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Smoke Test', nickname, pin: '1234', payload: null }),
    });
    const session = await json(created);
    token = typeof session?.token === 'string' ? session.token : '';
    record(
      'registo de conta descartável',
      created.status === 201 && Boolean(token),
      `HTTP ${created.status}${session?.error ? ` — ${session.error}` : ''}`,
    );

    if (token) {
      const pull = await request('/api/sync', { headers: { authorization: `Bearer ${token}` } });
      const snapshot = await json(pull);
      record('leitura da banca', pull.ok && snapshot?.revision === 0, `revisão ${snapshot?.revision}`);

      // The verdict request is what wakes the referee: it must answer (with or
      // without new legs) instead of timing out while it sweeps.
      // The endpoint is a URL the Worker POSTs to, so anything outside the
      // known push services must be refused before it is stored.
      const foreign = await request('/api/push', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://exemplo.example/push',
          keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) },
        }),
      });
      record('subscrição de push estranha recusada', foreign.status === 400, `HTTP ${foreign.status}`);

      const verdicts = await request('/api/settlements?after=0', {
        headers: { authorization: `Bearer ${token}` },
      });
      const list = await json(verdicts);
      record(
        'pedido de vereditos',
        verdicts.ok && Array.isArray(list?.legs),
        `HTTP ${verdicts.status} · ${list?.legs?.length ?? 0} pernas`,
      );

      const deadToken = token;
      const removed = await request('/api/account', {
        method: 'DELETE',
        headers: { authorization: `Bearer ${deadToken}` },
      });
      if (removed.status === 204) token = '';
      record('conta apagada', removed.status === 204, `HTTP ${removed.status}`);

      const dead = await request('/api/sync', { headers: { authorization: `Bearer ${deadToken}` } });
      record('token apagado deixa de servir', dead.status === 401, `HTTP ${dead.status}`);
    }
  } finally {
    if (token) {
      await request('/api/account', {
        method: 'DELETE',
        headers: { authorization: `Bearer ${token}` },
      }).catch(() => undefined);
    }
  }

  const after = await json(await request('/api/heartbeat'));
  const sweep = after?.lastSweep;
  if (sweep) {
    console.log(
      `   árbitro: ${sweep.trigger ?? '—'} · ${sweep.groups ?? 0} grupos · ${sweep.settled ?? 0} pernas fechadas`,
    );
  }
}

/** Optional: proves the scheduler token still works and asks for a sweep now. */
async function checkReferee() {
  if (!ADMIN_TOKEN) {
    console.log('· /api/settle não verificado (SMOKE_ADMIN_TOKEN não definido)');
    return;
  }
  const res = await request('/api/settle', { headers: { 'x-admin-token': ADMIN_TOKEN } });
  const body = await json(res);
  record('varredura com token', res.ok && body?.ok === true, `HTTP ${res.status}`);
}

console.log(`BetBet smoke · ${BASE}\n`);
const started = Date.now();
try {
  await checkSite();
  await checkApi();
  await checkReferee();
} catch (error) {
  record('execução', false, String(error?.message ?? error));
}
const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n${failures === 0 ? 'Tudo verde' : `${failures} passo(s) falharam`} em ${seconds} s`);
process.exit(failures === 0 ? 0 : 1);
