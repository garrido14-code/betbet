import { describe, expect, it } from 'vitest';
import { TABS, stripMode } from './tabs';

describe('stripMode', () => {
  it('fills the bar on the games page, whose list it scrolls', () => {
    expect(stripMode('jogos')).toBe('strip');
  });

  it('holds the bar empty on every other tab, so the content does not jump', () => {
    for (const tab of TABS.filter((name) => name !== 'jogos')) {
      expect(stripMode(tab)).toBe('gap');
    }
  });

  it('knows every tab of the app', () => {
    expect(TABS).toEqual(['jogos', 'vivo', 'bilhete', 'ranking', 'sala', 'conta']);
  });
});
