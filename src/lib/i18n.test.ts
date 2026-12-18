import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Node } from 'typescript';
import { describe, expect, it } from 'vitest';
import { VOID_CAUSE_FALLBACK, VOID_CAUSE_TEXT } from '../../shared/void-reasons.js';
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
