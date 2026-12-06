import { describe, expect, it } from 'vitest';
import { IDLE_SWEEP_POLLS, LIVE_POLL_MS, LIVE_TAB_POLL_MS, createIdleSweep, livePollMs, sweepSize } from './poll';

/** The 220 ESPN competitions, as the app holds them. */
const ALL = Array.from({ length: 220 }, (_, i) => `liga.${i + 1}`);

/** A poll: the picker answers what to ask, discoveries leave the idle list. */
function polling(idleOf: (known: Set<string>) => string[]) {
  const asked: string[][] = [];
  const known = new Set<string>();
  const next = createIdleSweep(sweepSize(ALL.length));
  return {
    asked,
    known,
    poll() {
      const slice = next(idleOf(known));
      asked.push(slice);
      return slice;
    },
  };
}

const idleFromAll = (known: Set<string>) => ALL.filter((slug) => !known.has(slug));

describe('sweepSize', () => {
  it('spreads the whole list over the planned number of polls', () => {
    expect(sweepSize(220)).toBe(22);
    expect(sweepSize(220) * IDLE_SWEEP_POLLS).toBeGreaterThanOrEqual(220);
    expect(sweepSize(220, 10)).toBe(22);
  });

  it('never asks nothing, even for an empty or tiny list', () => {
    expect(sweepSize(0)).toBe(1);
    expect(sweepSize(1)).toBe(1);
  });
});

describe('createIdleSweep', () => {
  it('asks every one of the 220 competitions within 10 polls', () => {
    const run = polling(idleFromAll);
    for (let i = 0; i < IDLE_SWEEP_POLLS; i += 1) run.poll();

    const asked = run.asked.flat();
    expect(new Set(asked).size).toBe(220);
    expect(asked).toHaveLength(220);
    expect([...new Set(asked)].sort()).toEqual([...ALL].sort());
  });

  it('asks a competition only once before the sweep starts over', () => {
    const run = polling(idleFromAll);
    for (let i = 0; i < IDLE_SWEEP_POLLS; i += 1) {
      const slice = run.poll();
      for (const slug of slice) run.known.add(slug);
    }
    run.poll();
    const asked = run.asked.flat();
    expect(new Set(asked).size).toBe(asked.length);
  });

  it('still covers everything when discoveries shrink the idle list mid-sweep', () => {
    const run = polling(idleFromAll);
    for (let i = 0; i < IDLE_SWEEP_POLLS; i += 1) {
      const slice = run.poll();
      // Half of what is asked turns out to have a match and leaves the idle list.
      slice.forEach((slug, index) => {
        if (index % 2 === 0) run.known.add(slug);
      });
    }
    const asked = new Set(run.asked.flat());
    expect(asked.size).toBe(220);
  });

  it('keeps asking the leagues that never show a match', () => {
    const known = new Set(ALL.slice(0, 198));
    const idle = idleFromAll(known);
    const next = createIdleSweep(sweepSize(idle.length));
    const asked: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const slice = next(idle);
      expect(slice.length).toBeLessThanOrEqual(3);
      asked.push(...slice);
    }
    expect(asked).toHaveLength(idle.length);
    expect(new Set(asked).size).toBe(idle.length);
    expect([...asked].sort()).toEqual([...idle].sort());
  });

  it('starts a new sweep once everything has been asked', () => {
    const next = createIdleSweep(2);
    expect(next(['a', 'b', 'c'])).toEqual(['a', 'b']);
    expect(next(['a', 'b', 'c'])).toEqual(['c']);
    expect(next(['a', 'b', 'c'])).toEqual(['a', 'b']);
  });

  it('asks nothing when every competition already has a match today', () => {
    const next = createIdleSweep(22);
    expect(next([])).toEqual([]);
  });
});

describe('livePollMs', () => {
  it('asks the live board more often while the live screen is open', () => {
    expect(livePollMs(true)).toBe(LIVE_TAB_POLL_MS);
    expect(livePollMs(true)).toBeLessThan(livePollMs(false));
  });

  it('keeps the slower beat everywhere else', () => {
    expect(livePollMs(false)).toBe(LIVE_POLL_MS);
  });
});
