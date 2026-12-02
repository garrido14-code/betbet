import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEAGUES, feedStale, fetchDay } from './espn';

/**
 * A Worker that answers with everything it has stored for the day, up to the
 * `budget` competitions one invocation may fetch. An ESPN URL is a failure: the
 * whole point of the feed is that the browser never talks to ESPN.
 */
function endpoint(budget = 20, options: { stalls?: boolean; throttled?: boolean } = {}) {
  const calls: string[] = [];
  const stored = new Set<string>();
  const impl = async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (!url.startsWith('/api/feed')) throw new Error(`pedido directo à ESPN: ${url}`);
    const params = new URL(url, 'https://betbet.example').searchParams;
    const asked = params.get('leagues')?.split(',').filter(Boolean) ?? null;
    if (asked && !options.stalls) for (const slug of asked.slice(0, budget)) stored.add(slug);
    const leagues: Record<string, unknown[]> = {};
    for (const slug of stored) if (!asked || asked.includes(slug)) leagues[slug] = [];
    return {
      ok: true,
      json: async () => ({
        day: params.get('day'),
        at: 1,
        leagues,
        missing: [],
        unchanged: [],
        ...(options.throttled ? { stale: true, throttled: true } : {}),
      }),
    } as unknown as Response;
  };
  return { calls, stored, impl };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the worker holding the feed back', () => {
  it('remembers why the answer came from the cache', async () => {
    const feed = endpoint(20, { throttled: true });
    vi.stubGlobal('fetch', feed.impl);

    expect(feedStale()).toBe(false);
    await fetchDay('20261201');

    // The app can now say the odds are old instead of showing them as fresh.
    expect(feedStale()).toBe(true);
  });
});

describe('fetchDay', () => {
  it('brings the whole table through the endpoint, one invocation budget at a time', async () => {
    const feed = endpoint(20);
    vi.stubGlobal('fetch', feed.impl);

    await fetchDay('20261201');

    // One request for everything cached, then 220 / 20 rounds.
    expect(feed.calls).toHaveLength(1 + Math.ceil(LEAGUES.length / 20));
    expect(feed.stored.size).toBe(LEAGUES.length);
    // Nothing went to ESPN: the endpoint covered the day.
    expect(feed.calls.every((url) => url.startsWith('/api/feed'))).toBe(true);
  });

  it('stops asking when a round answers nothing, instead of asking the same names again', async () => {
    const feed = endpoint(20, { stalls: true });
    const espn = vi.fn(async () => {
      throw new Error('ESPN indisponível');
    });
    vi.stubGlobal('fetch', (input: RequestInfo | URL) =>
      String(input).startsWith('/api/feed') ? feed.impl(input) : espn(),
    );

    await fetchDay('20261201');

    // The uncached first request, then a single round that made no progress.
    expect(feed.calls).toHaveLength(2);
    // The rest was tried directly, which is the last resort and not a crash.
    expect(espn).toHaveBeenCalled();
  });
});
