import { describe, expect, it } from 'vitest';
import { STALE_SWEEP_MS, sweepStale } from './freshness';

const NOW = Date.UTC(2026, 10, 30, 0, 30, 0);

describe('sweepStale', () => {
  it('says nothing before the heartbeat has answered', () => {
    expect(sweepStale(null, NOW)).toBe(false);
  });

  it('stays quiet while the referee keeps up', () => {
    expect(sweepStale(NOW - 60_000, NOW)).toBe(false);
    expect(sweepStale(NOW - STALE_SWEEP_MS, NOW)).toBe(false);
  });

  it('warns once the last sweep is older than the window', () => {
    expect(sweepStale(NOW - STALE_SWEEP_MS - 1, NOW)).toBe(true);
    expect(sweepStale(NOW - 3 * 60 * 60_000, NOW)).toBe(true);
  });

  it('tolerates a server clock that answers ahead of ours', () => {
    expect(sweepStale(NOW + 60_000, NOW)).toBe(false);
  });
});
