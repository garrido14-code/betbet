import { describe, expect, it } from 'vitest';
import {
  HELD_BACK_ODDS_WARNING,
  NO_CONTACT_WARNING,
  STALE_RESULTS_MS,
  feedState,
  oddsWarning,
  resultsStale,
} from './freshness';

const NOW = Date.UTC(2026, 10, 30, 0, 30, 0);

describe('resultsStale', () => {
  it('says nothing before the heartbeat has answered', () => {
    expect(resultsStale(null, NOW)).toBe(false);
  });

  it('stays quiet while the feed keeps confirming', () => {
    expect(resultsStale(NOW - 60_000, NOW)).toBe(false);
    expect(resultsStale(NOW - STALE_RESULTS_MS, NOW)).toBe(false);
  });

  it('warns once the last confirmation is older than the window', () => {
    expect(resultsStale(NOW - STALE_RESULTS_MS - 1, NOW)).toBe(true);
    expect(resultsStale(NOW - 3 * 60 * 60_000, NOW)).toBe(true);
  });

  it('tolerates a server clock that answers ahead of ours', () => {
    expect(resultsStale(NOW + 60_000, NOW)).toBe(false);
  });
});

describe('feedState', () => {
  it('stays unknown while the first heartbeat has not answered', () => {
    expect(feedState(null, false, NOW)).toBe('unknown');
  });

  it('is confirmed while the feed keeps confirming', () => {
    expect(feedState(NOW - 30_000, false, NOW)).toBe('confirmed');
  });

  it('is unconfirmed once the last confirmation is old', () => {
    expect(feedState(NOW - STALE_RESULTS_MS - 1, false, NOW)).toBe('unconfirmed');
  });

  it('lets a fresh confirmation outvote a failed heartbeat', () => {
    // The answer arrived a moment ago: a lost status check does not make it old.
    expect(feedState(NOW - 30_000, true, NOW)).toBe('confirmed');
  });

  it('treats a failed heartbeat as unconfirmed when nothing confirmed recently', () => {
    expect(feedState(null, true, NOW)).toBe('unconfirmed');
    expect(feedState(NOW - STALE_RESULTS_MS - 1, true, NOW)).toBe('unconfirmed');
  });
});

describe('oddsWarning', () => {
  it('names the write limit when the server held the odds back', () => {
    expect(oddsWarning('confirmed', true)).toBe(HELD_BACK_ODDS_WARNING);
    expect(oddsWarning('unconfirmed', true)).toBe(HELD_BACK_ODDS_WARNING);
  });

  it('names the lost contact when nothing confirms', () => {
    expect(oddsWarning('unconfirmed', false)).toBe(NO_CONTACT_WARNING);
  });

  it('says nothing while the feed is confirmed', () => {
    expect(oddsWarning('confirmed', false)).toBeNull();
    expect(oddsWarning('unknown', false)).toBeNull();
  });
});
