/**
 * A call before a local function literal binds outward only where textual order is run order.
 * The hook has no syntax tree, so the capture pass records the calls whose run order may differ
 * (loops, deferred evaluation, parameter defaults, formulas, NSE braces) as `line:column` keys of
 * the call anchor, and the keys cross the worker boundary and the parse cache as part of the
 * file's capture side channel. This pins that each key equals the start of the reference site it
 * names (plain, infix and setter calls) and that a restored record equals a cold one.
 */
import { describe, expect, it } from 'vitest';
import type { ParsedFile } from 'gitnexus-shared';
import { extractParsedFile } from '../../../../src/core/ingestion/scope-extractor-bridge.js';
import { rProvider } from '../../../../src/core/ingestion/languages/r.js';
import { rScopeResolver } from '../../../../src/core/ingestion/languages/r/scope-resolver.js';

type Channel = {
  kind: string;
  r6PrivateMembers: string[];
  orderUnsafeCalls: string[];
  unknownBindings: { frame: string; name: string; line: number; col: number }[];
  assignDefinitions: string[];
};

const SOURCE = [
  'plain_safe <- function() { safe_call(); `%+%`(1, 2) }',
  'loops <- function(x) {',
  '  for (i in x) { loop_plain(i) }',
  '  while (TRUE) { loop_infix <- 1 %loop% 2; break }',
  '  repeat { names(x) <- loop_setter(x); break }',
  '}',
  'deferred <- function(a = default_call()) {',
  '  on.exit(exit_call())',
  '  tryCatch(try_body(), finally = finally_call())',
  '  tryCatch(finally = early_finally_call(), try_body())',
  '  observe({ nse_call() })',
  '  y ~ formula_call()',
  '  delayedAssign("v", delayed_call())',
  '  local({ block_call() })',
  '  suppressWarnings({ quiet_call() })',
  '}',
  '',
].join('\n');

const collect = (filePath: string) =>
  rProvider.collectCaptureSideChannel?.(filePath) as Channel | undefined;

function parse(source: string, filePath: string): ParsedFile {
  const file = extractParsedFile(rProvider, source, filePath);
  if (file === undefined) throw new Error('no ParsedFile');
  return file;
}

const keyOf = (file: ParsedFile, name: string): string => {
  const site = file.referenceSites.find((s) => s.name === name && s.atRange !== undefined);
  if (site?.atRange === undefined) throw new Error(`no site ${name}`);
  return `${site.atRange.startLine}:${site.atRange.startCol}`;
};

describe('order-unsafe calls: the capture side channel', () => {
  it('keys equal the site start for plain, infix and setter calls', () => {
    const file = parse(SOURCE, 'R/order.R');
    const unsafe = new Set(collect('R/order.R')?.orderUnsafeCalls);
    for (const name of [
      'loop_plain',
      '`%loop%`',
      '`names<-`',
      'loop_setter',
      'default_call',
      'exit_call',
      'early_finally_call',
      'nse_call',
      'formula_call',
      'delayed_call',
    ]) {
      expect(unsafe.has(keyOf(file, name)), name).toBe(true);
    }
  });

  it('leaves in-order calls out: straight-line, block-scope braces and transparent wrappers', () => {
    const file = parse(SOURCE, 'R/order.R');
    const unsafe = new Set(collect('R/order.R')?.orderUnsafeCalls);
    for (const name of [
      'safe_call',
      '`%+%`',
      'try_body',
      'block_call',
      'quiet_call',
      'finally_call',
    ]) {
      expect(unsafe.has(keyOf(file, name)), name).toBe(false);
    }
  });

  it('is plain data that survives a structured clone', () => {
    parse(SOURCE, 'R/order.R');
    const channel = collect('R/order.R');
    expect(structuredClone(channel)).toEqual(channel);
  });

  it('a warm (restored) record equals the cold one, and a file without a channel clears it', () => {
    const file = parse(SOURCE, 'R/warm.R');
    const cold = collect('R/warm.R');
    expect(cold?.orderUnsafeCalls.length).toBeGreaterThan(0);

    parse('free <- function() 4\n', 'R/warm.R');
    expect(collect('R/warm.R')).toBeUndefined();

    rScopeResolver.applyCaptureSideChannel?.({ ...file, captureSideChannel: cold });
    const warm = collect('R/warm.R');
    expect(new Set(warm?.orderUnsafeCalls)).toEqual(new Set(cold?.orderUnsafeCalls));

    rScopeResolver.applyCaptureSideChannel?.({ ...file, captureSideChannel: undefined });
    expect(collect('R/warm.R')).toBeUndefined();
  });
});

describe('bindings without a definition node: the capture side channel', () => {
  const BINDINGS = [
    'f <- function(a, b = NULL, c = 1) {',
    '  a <- identity',
    '  b <- 2',
    '  for (c in 1) 2',
    '  a <- function() 1',
    '  b <- function() 1',
    '  c <- function() 1',
    '  other <- identity',
    '  assign("d", function() 1)',
    '  y <- assign("d", function() 2)',
    '  list2env(list(d = function() 3), environment())',
    '}',
    '',
  ].join('\n');

  it('records formals, assignments and for variables of names a literal also defines', () => {
    parse(BINDINGS, 'R/bind.R');
    const found = collect('R/bind.R')?.unknownBindings ?? [];
    expect(found.map((b) => `${b.name}@${b.line}`).sort()).toEqual([
      'a@1',
      'a@2',
      'b@1',
      'c@4',
      'd@10',
      'd@11',
    ]);
    expect(collect('R/bind.R')?.assignDefinitions).toEqual(['9:2']);
  });

  it('a warm (restored) record equals the cold one', () => {
    const file = parse(BINDINGS, 'R/bind-warm.R');
    const cold = collect('R/bind-warm.R');
    expect(structuredClone(cold)).toEqual(cold);

    parse('free <- function() 4\n', 'R/bind-warm.R');
    expect(collect('R/bind-warm.R')).toBeUndefined();

    rScopeResolver.applyCaptureSideChannel?.({ ...file, captureSideChannel: cold });
    expect(collect('R/bind-warm.R')).toEqual(cold);
  });
});
