import { describe, expect, it } from 'vitest';
import { mergeMessages, nextSince, type ChatMessage } from './chat';

const msg = (id: string, at: number): ChatMessage => ({ id, nickname: 'ana', body: id, at });

describe('the room merge', () => {
  it('keeps one row per id when a poll lands after the send', () => {
    const current = [msg('a', 1000), msg('b', 2000)];

    expect(mergeMessages(current, [msg('b', 2000), msg('c', 3000)])).toEqual([
      msg('a', 1000),
      msg('b', 2000),
      msg('c', 3000),
    ]);
  });

  it('orders a late answer by time, and drops the oldest past the cap', () => {
    expect(mergeMessages([msg('b', 2000)], [msg('a', 1000)], 2)).toEqual([msg('a', 1000), msg('b', 2000)]);
    expect(mergeMessages([msg('a', 1), msg('b', 2), msg('c', 3)], [], 2)).toEqual([msg('b', 2), msg('c', 3)]);
  });
});

describe('the poll mark', () => {
  it('never moves on an empty page', () => {
    expect(nextSince(5000, [])).toBe(5000);
  });

  it('moves to the newest message, and never back', () => {
    expect(nextSince(5000, [msg('d', 4000), msg('e', 6000)])).toBe(6000);
    expect(nextSince(7000, [msg('f', 6000)])).toBe(7000);
  });
});
