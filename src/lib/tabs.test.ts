import { describe, expect, it } from 'vitest';
import { TABS, showsStrip } from './tabs';

describe('showsStrip', () => {
  it('shows the strip on the games page, whose list it scrolls', () => {
    expect(showsStrip('jogos')).toBe(true);
  });

  it('keeps it off every other tab, where no day is on screen', () => {
    expect(TABS.filter((tab) => tab !== 'jogos').filter(showsStrip)).toEqual([]);
  });

  it('knows every tab of the app', () => {
    expect(TABS).toEqual(['jogos', 'vivo', 'bilhete', 'ranking', 'sala', 'conta']);
  });
});
