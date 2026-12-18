import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Node } from 'typescript';
import { describe, expect, it } from 'vitest';
import { VOID_CAUSE_FALLBACK, VOID_CAUSE_TEXT } from '../../shared/void-reasons.js';
import * as serverI18n from '../../worker/i18n.js';
import * as pushModule from '../../worker/push.js';
import {
  BETTING_CLOSED_AT_KICKOFF,
  MARKET_GROUPS,
  MARKET_KEYS,
  marketGroupLabel,
  unplayedLabel,
} from './espn';
import { EN } from './i18n';
import { ACHIEVEMENTS, MISSIONS } from './progress';

const require = createRequire(import.meta.url);
const ts = require('typescript') as typeof import('typescript');
const SRC = fileURLToPath(new URL('..', import.meta.url));
const WORKER = fileURLToPath(new URL('../../worker/', import.meta.url));

type Language = 'pt' | 'en';
type PushMessage = { title: string; body: string; url: string; tag: string };
type MessageBuilder = (lang: Language) => PushMessage;

const { EN_ERRORS, VOID_CAUSE_EN, translateError, voidCauseText } = serverI18n as unknown as {
  EN_ERRORS: Record<string, string>;
  VOID_CAUSE_EN: Record<string, string>;
  translateError: (lang: string, message: string) => string;
  voidCauseText: (lang: string, key: string | null | undefined, fallback: string) => string;
};

const {
  messageFor,
  messageForInactiveWarning,
  messageForKickoff,
  messageForLeagueWarning,
  messageForMorning,
  messageForOpenVoid,
  messageForValidation,
  messageForWeeklyRecap,
} = pushModule as unknown as {
  messageFor: (counts: Record<string, unknown>, now: number, lang?: Language) => PushMessage;
  messageForInactiveWarning: (warning: Record<string, unknown>, now: number, lang?: Language) => PushMessage;
  messageForKickoff: (tickets: Array<Record<string, unknown>>, now: number, lang?: Language) => PushMessage | null;
  messageForLeagueWarning: (warning: Record<string, unknown>, now: number, lang?: Language) => PushMessage;
  messageForMorning: (
    data: { counts?: Record<string, unknown>; tickets?: Array<{ odds: number }> },
    now: number,
    lang?: Language,
  ) => PushMessage;
  messageForOpenVoid: (tickets: Array<Record<string, unknown>>, now: number, lang?: Language) => PushMessage;
  messageForValidation: (item: Record<string, unknown>, now: number, lang?: Language) => PushMessage;
  messageForWeeklyRecap: (recap: Record<string, unknown>, now: number, lang?: Language) => PushMessage;
};

/** Production TypeScript files under src, without tests, the dictionary itself or the setup shim. */
function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry.name)) continue;
    if (entry.name.includes('.test.')) continue;
    const rel = relative(SRC, full);
    if (rel === join('lib', 'i18n.ts') || rel === 'test-setup.ts') continue;
    files.push(full);
  }
  return files;
}

function addStrings(node: Node, out: Set<string>) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    if (node.text) out.add(node.text);
    return;
  }
  ts.forEachChild(node, (child) => addStrings(child, out));
}

/** Every string literal passed to t(), including fallbacks like t(reason ?? '...'). */
function literalKeys(): Set<string> {
  const keys = new Set<string>();
  const visit = (node: Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 't' &&
      node.arguments.length > 0
    ) {
      addStrings(node.arguments[0], keys);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sourceFiles(SRC)) {
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, kind);
    visit(ast);
  }
  return keys;
}

function read(rel: string): string {
  return readFileSync(join(SRC, rel), 'utf8');
}

function unescape(value: string): string {
  return value.replace(/\\(.)/g, '$1');
}

function matches(source: string, pattern: RegExp): string[] {
  return [...source.matchAll(pattern)].map((m) => unescape(m[1])).filter(Boolean);
}

function block(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = from < 0 ? -1 : source.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error(`Could not find block starting at: ${start}`);
  return source.slice(from, to + end.length);
}

/**
 * Keys translated through variables rather than a literal t() argument: the
 * lists of missions, achievements, slides, tabs, badges, market groups,
 * freshness warnings, void causes and tag/status maps.
 */
function dynamicKeys(): Set<string> {
  const keys = new Set<string>();
  const add = (...values: Array<string | null | undefined>) => {
    for (const value of values) if (value) keys.add(value);
  };

  for (const mission of MISSIONS) add(mission.label);
  for (const achievement of ACHIEVEMENTS) add(achievement.label, achievement.hint);
  for (const group of MARKET_GROUPS) add(group.title);
  for (const market of MARKET_KEYS) add(marketGroupLabel(market));
  add(unplayedLabel('Cancelled'), unplayedLabel('Abandoned'), unplayedLabel(''));
  add(BETTING_CLOSED_AT_KICKOFF);
  add(...Object.values(VOID_CAUSE_TEXT), VOID_CAUSE_FALLBACK);

  const slides = block(read('components/Onboarding.tsx'), 'const SLIDES = [', '];');
  add(...matches(slides, /(?:title|body):\s*'((?:[^'\\]|\\.)*)'/g));

  const tabs = block(read('components/BottomNav.tsx'), 'const ITEMS', '];');
  add(...matches(tabs, /label:\s*'((?:[^'\\]|\\.)*)'/g));

  add(...matches(read('components/Account.tsx'), /txt:\s*'((?:[^'\\]|\\.)*)'/g));

  const stamps = block(read('components/ReceiptCard.tsx'), 'const STAMPS', '};');
  add(...matches(stamps, /text:\s*'((?:[^'\\]|\\.)*)'/g));

  const statuses = block(read('components/PlayerCard.tsx'), 'const STATUS', '};');
  add(...matches(statuses, /^\s*\w+:\s*'((?:[^'\\]|\\.)*)'/gm));

  const moves = block(read('components/Ranking.tsx'), 'const MOVE_LABEL', ';');
  add(...matches(moves, /:\s*'((?:[^'\\]|\\.)*)'/g));

  const sourceTag = read('components/ui.tsx').match(/function SourceTag\(\{ tag \}: \{ tag: ([^}]+) \}\)/);
  if (!sourceTag) throw new Error('Could not find the SourceTag tag union');
  add(...matches(sourceTag[1], /'([^']*)'/g));

  add(...matches(read('lib/espn.ts'), /closedReason\s*(?::|=)\s*'((?:[^'\\]|\\.)*)'/g));

  const freshness = read('lib/freshness.ts');
  add(...matches(freshness, /export const [A-Z0-9_]+ =\s*'((?:[^'\\]|\\.)*)'/g));
  add(...matches(freshness, /const UNCONFIRMED_ODDS_NOTE_SOURCE =\s*'((?:[^'\\]|\\.)*)'/g));

  return keys;
}

const used = new Set([...literalKeys(), ...dynamicKeys()]);
const english = new Set(Object.keys(EN));

describe('i18n dictionary coverage', () => {
  it('has an EN entry for every key used in t() and in dynamic lists', () => {
    const missing = [...used].filter((key) => !english.has(key)).sort();
    expect(missing).toEqual([]);
  });

  it('has no orphan keys in EN', () => {
    const orphans = [...english].filter((key) => !used.has(key)).sort();
    expect(orphans).toEqual([]);
  });
});

/** Error/message strings emitted by the Worker, including translateError() arguments. */
function serverErrorKeys(): { literals: Set<string>; templates: string[] } {
  const literals = new Set<string>();
  const templates: string[] = [];
  const addValue = (node: Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (node.text) literals.add(node.text);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      templates.push(node.head.text + node.templateSpans.map((span) => `12${span.literal.text}`).join(''));
    }
  };
  const visit = (node: Node) => {
    if (ts.isPropertyAssignment(node)) {
      const name =
        ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : '';
      if (name === 'error' || name === 'message') addValue(node.initializer);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'translateError' &&
      node.arguments.length > 1
    ) {
      addValue(node.arguments[1]);
    }
    ts.forEachChild(node, visit);
  };
  const files = readdirSync(WORKER).filter(
    (file) => file.endsWith('.js') && !file.includes('.test.') && file !== 'i18n.js',
  );
  for (const file of files) {
    const ast = ts.createSourceFile(
      file,
      readFileSync(join(WORKER, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    visit(ast);
  }
  return { literals, templates };
}

const server = serverErrorKeys();
const serverEnglish = EN_ERRORS as Record<string, string>;
const serverDictionary = new Set(Object.keys(serverEnglish));

// A winter evening in Lisbon, so the clock in the push bodies reads as UTC.
const PUSH_AT = Date.UTC(2026, 10, 14, 22, 13);
const pushMessages: Array<[string, MessageBuilder]> = [
  ['win', (lang) => messageFor({ won: 1, payout: 45, xp: 1.8, bets: ['b1'] }, PUSH_AT, lang)],
  ['loss', (lang) => messageFor({ won: 0, lost: 1, xp: -2 }, PUSH_AT, lang)],
  ['refund', (lang) => messageFor({ won: 0, lost: 0, voided: 1, refund: 10, causes: ['late'] }, PUSH_AT, lang)],
  ['all refunded', (lang) => messageFor({ won: 0, lost: 0, voided: 2, refund: 20, causes: ['late', 'missing'] }, PUSH_AT, lang)],
  ['mixed', (lang) => messageFor({ won: 2, lost: 1, voided: 1, refund: 5, causes: ['postponed'] }, PUSH_AT, lang)],
  ['open void one', (lang) => messageForOpenVoid([{ betId: 'b1', odds: 3.4, cause: 'postponed' }], PUSH_AT, lang)],
  ['open void many', (lang) => messageForOpenVoid([{ betId: 'a', odds: 2.1 }, { betId: 'b', odds: 3.4 }], PUSH_AT, lang)],
  ['kickoff one', (lang) => messageForKickoff([{ betId: 'b1', kickoff: PUSH_AT + 18 * 60000 }], PUSH_AT, lang)!],
  ['kickoff many', (lang) => messageForKickoff([{ betId: 'a', kickoff: PUSH_AT + 10 * 60000 }, { betId: 'b', kickoff: PUSH_AT + 18 * 60000 }], PUSH_AT, lang)!],
  ['morning settled', (lang) => messageForMorning({ counts: { won: 2, payout: 64, voided: 1, refund: 10, causes: ['late'] }, tickets: [{ odds: 2.1 }] }, PUSH_AT, lang)],
  ['morning repriced', (lang) => messageForMorning({ counts: { won: 1, payout: 20 }, tickets: [{ odds: 2.1 }, { odds: 1.4 }] }, PUSH_AT, lang)],
  ['weekly up', (lang) => messageForWeeklyRecap({ accountId: 'a', weeklyXp: 120, oldDivision: 2, newDivision: 1, prizePoints: 200, rank: 1 }, PUSH_AT, lang)],
  ['weekly down', (lang) => messageForWeeklyRecap({ accountId: 'a', weeklyXp: 10, oldDivision: 1, newDivision: 2, prizePoints: 0, rank: 9 }, PUSH_AT, lang)],
  ['weekly stay', (lang) => messageForWeeklyRecap({ accountId: 'a', weeklyXp: 5, oldDivision: 2, newDivision: 2 }, PUSH_AT, lang)],
  ['promotion tie', (lang) => messageForLeagueWarning({ accountId: 'a', kind: 'promotion', division: 2 }, PUSH_AT, lang)],
  ['promotion gap', (lang) => messageForLeagueWarning({ accountId: 'a', kind: 'promotion', division: 2, gap: 4.5 }, PUSH_AT, lang)],
  ['relegation inactive', (lang) => messageForLeagueWarning({ accountId: 'b', kind: 'relegation', division: 2, inactive: true }, PUSH_AT, lang)],
  ['relegation gap', (lang) => messageForLeagueWarning({ accountId: 'b', kind: 'relegation', division: 1, gap: 2 }, PUSH_AT, lang)],
  ['relegation tie', (lang) => messageForLeagueWarning({ accountId: 'b', kind: 'relegation', division: 1, gap: 0 }, PUSH_AT, lang)],
  ['inactive many', (lang) => messageForInactiveWarning({ accountId: 'b', division: 2, places: 4 }, PUSH_AT, lang)],
  ['inactive one', (lang) => messageForInactiveWarning({ accountId: 'b', division: 1, places: 1 }, PUSH_AT, lang)],
  ['validation approved', (lang) => messageForValidation({ accountId: 'a', resolved: 2, refused: 0 }, PUSH_AT, lang)],
  ['validation refused', (lang) => messageForValidation({ accountId: 'a', resolved: 2, refused: 1 }, PUSH_AT, lang)],
  ['validation all refused', (lang) => messageForValidation({ accountId: 'a', resolved: 1, refused: 1 }, PUSH_AT, lang)],
];

const PORTUGUESE_IN_ENGLISH =
  /[À-ÿ]|\b(Bilhete|bilhete|ganho|ganhos|perdido|perdidos|devolvid[ao]s?|Confirmado|Toca|Resumo|divisão|múltipla|múltiplas|seleções|domingo|ranking|fundo|fechar|semana|validado|recusados|promoção|descida|inativ[oa]|Subiste|Desceste|Mantiveste)\b/;

describe('server error translations', () => {
  it('has an EN entry for every server error message', () => {
    const missing = [...server.literals].filter((key) => !serverDictionary.has(key)).sort();
    expect(missing).toEqual([]);
    for (const key of server.literals) {
      expect(translateError('en', key), key).not.toBe(key);
    }
  });

  it('translates dynamic error messages such as Máximo N caracteres', () => {
    for (const sample of server.templates) {
      expect(translateError('en', sample), sample).not.toBe(sample);
    }
  });

  it('has no orphan keys in EN_ERRORS', () => {
    const orphans = Object.keys(serverEnglish)
      .filter((key) => !server.literals.has(key))
      .sort();
    expect(orphans).toEqual([]);
  });
});

describe('push English messages', () => {
  const causeKeys = Object.keys(VOID_CAUSE_TEXT).sort();
  const causes = VOID_CAUSE_EN as Record<string, string>;

  it('has an EN cause for every shared void reason', () => {
    expect(Object.keys(causes).sort()).toEqual(causeKeys);
    for (const key of causeKeys) {
      expect(causes[key], key).toBeTruthy();
      expect(voidCauseText('en', key, 'fallback'), key).toBe(causes[key]);
      expect(causes[key], key).not.toBe(VOID_CAUSE_TEXT[key]);
    }
  });

  it('uses the English cause in every push that names a refund', () => {
    for (const key of causeKeys) {
      const cause = causes[key];
      expect(messageFor({ voided: 1, refund: 10, causes: [key] }, PUSH_AT, 'en').body).toContain(
        `Refunded: ${cause}`,
      );
      expect(
        messageForMorning({ counts: { voided: 1, refund: 10, causes: [key] } }, PUSH_AT, 'en').body,
      ).toContain(`Refunded: ${cause}`);
      expect(messageForOpenVoid([{ betId: 'b1', odds: 2, cause: key }], PUSH_AT, 'en').body).toContain(
        `Leg voided: ${cause}`,
      );
    }
    expect(messageFor({ voided: 1 }, PUSH_AT, 'en').body).toContain('Refunded: the leg did not count');
    expect(
      messageForMorning({ counts: { voided: 1 } }, PUSH_AT, 'en').body,
    ).toContain('Refunded: the leg did not count');
    expect(messageForOpenVoid([{ betId: 'b1', odds: 2 }], PUSH_AT, 'en').body).toContain('Leg voided');
  });

  it('builds every push message in English without Portuguese text', () => {
    for (const [name, build] of pushMessages) {
      const pt = build('pt');
      const en = build('en');
      expect(en.title, name).not.toBe(pt.title);
      expect(en.body, name).not.toBe(pt.body);
      expect(`${en.title} ${en.body}`, name).not.toMatch(PORTUGUESE_IN_ENGLISH);
    }
  });
});
