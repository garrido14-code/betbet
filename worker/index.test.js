import { describe, expect, it } from 'vitest';
import { sweepIfDue } from './index.js';

const MINUTE = 60 * 1000;

/** A store with nothing to settle: sweep() then only records the run. */
function fakeStore() {
  const state = { last: null, writes: [] };
  return {
    state,
    async lastSweep() {
      return state.last;
    },
    async markSweep(at, detail) {
      state.writes.push({ at, detail });
      state.last = { at, detail };
    },
    async dueLegGroups() {
      return [];
    },
    async expireLegs() {
      return [];
    },
    async pruneLegs() {},
  };
}

describe('sweepIfDue', () => {
  it('sweeps when the referee never ran', async () => {
    const store = fakeStore();
    const result = await sweepIfDue(store, 'request');

    expect(result).toEqual({
      groups: 0,
      fetched: 0,
      failed: 0,
      settled: 0,
      voided: 0,
      scored: 0,
      closed: [],
    });
    // The claim comes before the sweep, so a second request cannot start one.
    expect(store.state.writes[0].detail).toMatchObject({ trigger: 'request', running: true });
    expect(store.state.writes.at(-1).detail).toMatchObject({ trigger: 'request', settled: 0 });
  });

  it('keeps the ten-minute rhythm for ordinary requests', async () => {
    const store = fakeStore();
    store.state.last = { at: Date.now() - MINUTE, detail: null };

    expect(await sweepIfDue(store, 'request')).toBeNull();
    expect(store.state.writes).toHaveLength(0);
  });

  it('runs a minute after the last sweep when someone asks for verdicts', async () => {
    const store = fakeStore();
    store.state.last = { at: Date.now() - 61 * 1000, detail: null };

    const result = await sweepIfDue(store, 'settlement-poll', { every: MINUTE, maxGroups: 2 });

    expect(result?.settled).toBe(0);
    expect(store.state.writes.at(-1).detail).toMatchObject({ trigger: 'settlement-poll' });
  });

  it('still throttles the verdict poll to that minute', async () => {
    const store = fakeStore();
    store.state.last = { at: Date.now() - 30 * 1000, detail: null };

    expect(await sweepIfDue(store, 'settlement-poll', { every: MINUTE })).toBeNull();
    expect(store.state.writes).toHaveLength(0);
  });
});
