import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { fetchPortugalScores } from './portugal.js';

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/portugal/por2-202612-calendar.json', import.meta.url), 'utf8'),
);

const respondWith = (body) =>
  vi.fn(async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    }),
  );

describe('Liga Portugal scoreboard contract', () => {
  it('reads the final scores and kick-offs the referee settles with', async () => {
    const fetchImpl = respondWith(fixture);
    const sheet = await fetchPortugalScores(fetchImpl, 'por.2', '20261202');

    // The referee must hit the Liga Portugal calendar endpoint with the right
    // month, season and competition, or a renamed field slips through.
    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://www.ligaportugal.pt/api/v1/calendar/matches/month/12?season=20262027&competition=ligaportugalmeusuper',
    );

    // Both fixtures on this day are finished.
    expect(sheet.scores.get('pt-21102')).toEqual({ gh: 2, ga: 0 });
    expect(sheet.scores.get('pt-21103')).toEqual({ gh: 1, ga: 1 });
    expect(sheet.starts.get('pt-21102')).toBe(Date.parse('2026-12-02T18:00:00Z'));
    expect(sheet.starts.get('pt-21103')).toBe(Date.parse('2026-12-02T20:15:00Z'));
    expect(sheet.voids.size).toBe(0);
    expect(sheet.live.size).toBe(0);
  });

  it('leaves future matches out of scores, voids and live, but records their kick-off', async () => {
    const fetchImpl = respondWith(fixture);
    const sheet = await fetchPortugalScores(fetchImpl, 'por.2', '20261212');

    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://www.ligaportugal.pt/api/v1/calendar/matches/month/12?season=20262027&competition=ligaportugalmeusuper',
    );
    // Every fixture on this day is still scheduled.
    expect(sheet.scores.size).toBe(0);
    expect(sheet.voids.size).toBe(0);
    expect(sheet.live.size).toBe(0);
    // ...but their kick-offs are still recorded so late-arrival can be judged.
    expect(sheet.starts.get('pt-21405')).toBe(Date.parse('2026-12-12T11:00:00Z'));
  });

  it('returns an empty sheet for a day with no fixtures', async () => {
    const fetchImpl = respondWith([]);
    const sheet = await fetchPortugalScores(fetchImpl, 'por.2', '20261201');
    expect(sheet.scores.size).toBe(0);
    expect(sheet.voids.size).toBe(0);
    expect(sheet.starts.size).toBe(0);
    expect(sheet.live.size).toBe(0);
  });

  it('throws on an unknown league slug', async () => {
    const fetchImpl = respondWith(fixture);
    await expect(fetchPortugalScores(fetchImpl, 'por.999', '20261202')).rejects.toThrow();
  });
});
