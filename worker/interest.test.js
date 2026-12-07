import { describe, expect, it } from 'vitest';
import { handleApi, memoryStore } from './api.js';

/** A store that only knows how to answer the interest question. */
function store(rows) {
  const asked = [];
  return {
    asked,
    async ready() {},
    async matchInterest(ids) {
      asked.push(ids);
      return rows;
    },
  };
}

function get(target, path) {
  return handleApi(
    new Request(`https://betbet.test/api${path}`, {
      headers: { 'cf-connecting-ip': '198.51.100.9' },
    }),
    target,
    {},
  );
}

describe('GET /api/interest', () => {
  it('returns only counts that are a crowd, never a person', async () => {
    const target = store([
      { matchId: 'm1', people: 5 },
      { matchId: 'm2', people: 2 },
      { matchId: 'm3', people: 3 },
    ]);

    const response = await get(target, '/interest?ids=m1,m2,m3');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ counts: { m1: 5, m3: 3 } });
    expect(target.asked[0]).toEqual(['m1', 'm2', 'm3']);
  });

  it('answers with a minute of cache', async () => {
    const response = await get(store([]), '/interest?ids=m1');
    expect(response.headers.get('cache-control')).toBe('public, max-age=60');
  });

  it('asks about each id once, in the order given', async () => {
    const target = store([]);
    await get(target, '/interest?ids=m2,m1,m2');
    expect(target.asked[0]).toEqual(['m2', 'm1']);
  });

  it('caps the ids at a screenful', async () => {
    const target = store([]);
    const ids = Array.from({ length: 70 }, (_, i) => `m${i}`);

    await get(target, `/interest?ids=${ids.join(',')}`);

    expect(target.asked[0]).toHaveLength(60);
  });

  it('refuses a request with no usable ids', async () => {
    const target = store([]);
    const response = await get(target, '/interest?ids=, ,!');

    expect(response.status).toBe(400);
    expect(target.asked).toEqual([]);
  });
});

/** The store itself, so the filter is exercised and not just relayed. */
describe('GET /api/interest on the memory store', () => {
  it('counts only games that have not kicked off', async () => {
    const target = memoryStore();
    const now = Date.now();
    const soon = now + 60 * 60 * 1000;
    const past = now - 60 * 60 * 1000;
    const leg = (betId, matchId, kickoff) => ({
      betId,
      matchId,
      league: 'por.1',
      market: 'home',
      kickoff,
      day: '2026-12-07',
    });

    // Three players on the game to come, the same three on one already under way.
    for (const account of ['a1', 'a2', 'a3']) {
      await target.syncLegs(
        account,
        [leg(`soon-${account}`, 'future', soon), leg(`past-${account}`, 'past', past)],
        now,
      );
    }

    const response = await get(target, '/interest?ids=future,past');

    expect(await response.json()).toMatchObject({ counts: { future: 3 } });
  });
});
