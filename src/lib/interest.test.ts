import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadInterest, watchedIds } from './interest';

const reply = (counts: Record<string, number>) => ({
  ok: true,
  status: 200,
  json: async () => ({ counts }),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('watchedIds', () => {
  it('keeps each real id once', () => {
    expect(watchedIds(['m1', 'm1', '', 'bad id', 'm2'])).toEqual(['m1', 'm2']);
  });

  it('caps the list at a screenful', () => {
    const ids = Array.from({ length: 70 }, (_, i) => `m${i}`);
    expect(watchedIds(ids)).toHaveLength(60);
  });
});

describe('loadInterest', () => {
  it('asks once and serves the rest of the minute from cache', async () => {
    const fetchMock = vi.fn(async (_url: string) => reply({ m1: 4 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadInterest(['a1'], 1_000)).resolves.toEqual({ m1: 4 });
    await expect(loadInterest(['a1'], 2_000)).resolves.toEqual({ m1: 4 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/interest?ids=a1');
  });

  it('asks again once the minute is up', async () => {
    const fetchMock = vi.fn(async (_url: string) => reply({ m1: 5 }));
    vi.stubGlobal('fetch', fetchMock);

    await loadInterest(['b1'], 0);
    await loadInterest(['b1'], 60_001);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects when the server refuses, so the card shows no counter', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));

    await expect(loadInterest(['c1'], 0)).rejects.toThrow();
  });

  it('asks nothing when there is no real id', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadInterest(['', 'bad id'], 5_000)).resolves.toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
