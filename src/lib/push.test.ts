import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { state, pull, push } = vi.hoisted(() => ({
  state: {
    current: null as { accountId: string; token: string; revision: number; synced: string | null } | null,
  },
  pull: vi.fn(),
  push: vi.fn(),
}));

vi.mock('./account', () => ({
  account: () => state.current,
  pull,
  push,
  adoptRemote: vi.fn(),
  createAccount: vi.fn(),
  claimLink: vi.fn(),
  createLink: vi.fn(),
  forgetAccount: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

import { flushPush, pushSoon, syncNow } from './sync';

const snapshot = { revision: 1, updatedAt: 1, payload: null };

beforeEach(() => {
  vi.useFakeTimers();
  pull.mockReset();
  push.mockReset();
  pull.mockResolvedValue(snapshot);
  push.mockResolvedValue({ revision: 2, updatedAt: 2, payload: null });
  state.current = { accountId: 'acc', token: 'tok', revision: 1, synced: null };
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('pushSoon', () => {
  it('coalesces a burst of changes into a single push', async () => {
    pushSoon();
    await vi.advanceTimersByTimeAsync(1000);
    pushSoon();
    await vi.advanceTimersByTimeAsync(3000);

    expect(pull).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(pull).toHaveBeenCalledTimes(1));
  });

  it('flushes a pending push immediately', async () => {
    pushSoon();
    flushPush();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(10_000);
    expect(pull).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the device has no account', async () => {
    state.current = null;
    pushSoon();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pull).not.toHaveBeenCalled();
  });
});

describe('serial', () => {
  it('never lets two syncs overlap', async () => {
    let active = 0;
    let peak = 0;
    pull.mockImplementation(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      return snapshot;
    });

    await Promise.all([syncNow(), syncNow()]);

    expect(peak).toBe(1);
    expect(pull).toHaveBeenCalledTimes(2);
  });
});
