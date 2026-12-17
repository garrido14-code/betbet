import { describe, expect, it } from 'vitest';
import { weekCutIndexes, weekDestinations, weekZoneLines, type DivisionZone, type LeaderRow } from './ranking';

type You = LeaderRow & { weeklyRank: number | null; weeklyZone: 'up' | 'down' | null };

const you = (overrides: Partial<You> = {}): You => ({
  rank: 1,
  nickname: 'ana',
  name: 'Ana',
  xp: 0,
  wins: 0,
  settled: 0,
  division: 2,
  weeklyXp: 0,
  monthlyXp: 0,
  weeklySettled: 1,
  trophies: 0,
  prizePoints: 0,
  you: true,
  weeklyRank: 5,
  weeklyZone: null,
  ...overrides,
});

const zone: DivisionZone = {
  division: 2,
  players: 12,
  up: { places: 2, xp: 30 },
  down: { places: 2, xp: 4 },
};

describe('weekZoneLines', () => {
  it('says how far the last promotion place is', () => {
    expect(weekZoneLines(you({ weeklyRank: 5, weeklyXp: 25 }), zone)).toEqual([
      { tone: 'safe', text: 'Faltam 5,00 XP para o último lugar de subida.' },
      { tone: 'safe', text: 'Tens 21,00 XP de margem para a descida.' },
    ]);
  });

  it('uses the server flags for the zones the player is in', () => {
    expect(weekZoneLines(you({ weeklyRank: 2, weeklyXp: 40, weeklyZone: 'up' }), zone)).toEqual([
      { tone: 'up', text: 'Zona de subida: sobes se a semana acabar agora.' },
      { tone: 'safe', text: 'Tens 36,00 XP de margem para a descida.' },
    ]);
    expect(weekZoneLines(you({ weeklyRank: 11, weeklyXp: 2, weeklyZone: 'down' }), zone)).toEqual([
      { tone: 'safe', text: 'Faltam 28,00 XP para o último lugar de subida.' },
      { tone: 'down', text: 'Zona de descida: faltam 2,00 XP para sair.' },
    ]);
  });

  it('reads negative XP like any other number', () => {
    const below: DivisionZone = {
      division: 2,
      players: 12,
      up: { places: 2, xp: -2 },
      down: { places: 2, xp: -7 },
    };
    expect(weekZoneLines(you({ weeklyXp: -4 }), below)).toEqual([
      { tone: 'safe', text: 'Faltam 2,00 XP para o último lugar de subida.' },
      { tone: 'safe', text: 'Tens 3,00 XP de margem para a descida.' },
    ]);
    expect(weekZoneLines(you({ weeklyRank: 11, weeklyXp: -8, weeklyZone: 'down' }), below)).toEqual([
      { tone: 'safe', text: 'Faltam 6,00 XP para o último lugar de subida.' },
      { tone: 'down', text: 'Zona de descida: faltam 1,00 XP para sair.' },
    ]);
  });

  it('does not promise a way out when the tie decides', () => {
    const line = weekZoneLines(you({ weeklyXp: 4, weeklyRank: 11, weeklyZone: 'down' }), zone);
    expect(line[1]).toEqual({
      tone: 'down',
      text: 'Zona de descida: precisas de mais XP do que o último lugar seguro.',
    });
  });

  it('tells an inactive player when they go down or stay', () => {
    expect(weekZoneLines(you({ weeklySettled: 0, weeklyZone: 'down' }), zone)).toEqual([
      { tone: 'down', text: 'Sem bilhetes fechados esta semana: desces de divisão.' },
    ]);
    expect(weekZoneLines(you({ weeklySettled: 0 }), zone)).toEqual([
      { tone: 'idle', text: 'Sem bilhetes fechados esta semana: ficas na divisão.' },
    ]);
  });

  it('says nothing without a row or a division', () => {
    expect(weekZoneLines(null, zone)).toEqual([]);
    expect(weekZoneLines(you(), null)).toEqual([]);
  });

  it('does not invent a promotion out of division 1', () => {
    const first = { division: 1, players: 12, up: null, down: { places: 2, xp: 0 } };
    expect(weekZoneLines(you({ division: 1, weeklyRank: 1, weeklyXp: 0 }), first)).toEqual([
      { tone: 'safe', text: 'Tens 0,00 XP de margem para a descida.' },
    ]);
  });
});

/** A weekly list in display order, one row per `weeklySettled` value. */
const rows = (settled: number[]): LeaderRow[] =>
  settled.map((s, i) => you({ nickname: `p${i}`, weeklySettled: s, rank: i + 1, you: false }));

describe('weekDestinations', () => {
  it('marks the top places as up, the bottom places as down and the rest as stay', () => {
    expect(weekDestinations(rows([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]), zone)).toEqual([
      'up',
      'up',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'down',
      'down',
    ]);
  });

  it('marks inactive rows at the bottom as down', () => {
    expect(weekDestinations(rows([1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0]), zone)).toEqual([
      'up',
      'up',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'down',
      'down',
    ]);
  });

  it('marks only the inactive rows that actually go down', () => {
    const twoDown: DivisionZone = {
      division: 2,
      players: 13,
      up: { places: 2, xp: 30 },
      down: { places: 2, xp: 0 },
    };
    expect(weekDestinations(rows([1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]), twoDown)).toEqual([
      'up',
      'up',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'down',
      'down',
    ]);
  });

  it('marks four inactive rows as down when four places go down', () => {
    const fourDown: DivisionZone = {
      division: 2,
      players: 12,
      up: { places: 2, xp: 30 },
      down: { places: 4, xp: 10 },
    };
    expect(weekDestinations(rows([1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]), fourDown)).toEqual([
      'up',
      'up',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'down',
      'down',
      'down',
      'down',
    ]);
  });

  it('has no promotion in division 1', () => {
    const first = { division: 1, players: 12, up: null, down: { places: 2, xp: 0 } };
    expect(weekDestinations(rows([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]), first)).toEqual([
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'stay',
      'down',
      'down',
    ]);
  });

  it('marks everyone as stay when there is no zone or the zones overlap', () => {
    expect(weekDestinations(rows([1, 1, 1, 1]), null)).toEqual(['stay', 'stay', 'stay', 'stay']);
    expect(weekDestinations(rows([1, 1, 1]), zone)).toEqual(['stay', 'stay', 'stay']);
  });
});

describe('weekCutIndexes', () => {
  it('marks the line after the promotion places and the one before the last two', () => {
    expect(weekCutIndexes(rows([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]), zone)).toEqual({
      up: { after: 1, places: 2 },
      down: { before: 10, places: 2 },
    });
  });

  it('puts the descent line before the inactive rows at the bottom', () => {
    // Nine active players and two inactive ones: the last two rows are the inactive ones.
    expect(weekCutIndexes(rows([1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0]), zone).down).toEqual({
      before: 9,
      places: 2,
    });
  });

  it('puts the descent line before all inactive rows when they fill the descent', () => {
    const fourDown: DivisionZone = {
      division: 2,
      players: 12,
      up: { places: 2, xp: 30 },
      down: { places: 4, xp: 10 },
    };
    expect(weekCutIndexes(rows([1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]), fourDown).down).toEqual({
      before: 8,
      places: 4,
    });
  });

  it('draws nothing when the zones would overlap or there is no zone', () => {
    expect(weekCutIndexes(rows([1, 1, 1]), zone)).toEqual({ up: null, down: null });
    expect(weekCutIndexes(rows([1, 1, 1, 1]), null)).toEqual({ up: null, down: null });
  });

  it('has no promotion line in division 1', () => {
    const first = { division: 1, players: 12, up: null, down: { places: 2, xp: 0 } };
    expect(weekCutIndexes(rows([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]), first)).toEqual({
      up: null,
      down: { before: 10, places: 2 },
    });
  });
});
