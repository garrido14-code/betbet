import { describe, expect, it } from 'vitest';
import { showsStrip } from './tabs';

describe('showsStrip', () => {
  it('fills the bar on the games page, whose list it scrolls', () => {
    expect(showsStrip('jogos')).toBe(true);
  });

  it('holds it empty on every other tab, so the content below does not jump', () => {
    const others = ['vivo', 'bilhete', 'ranking', 'sala', 'conta'] as const;
    expect(others.map(showsStrip)).toEqual([false, false, false, false, false]);
  });
});
