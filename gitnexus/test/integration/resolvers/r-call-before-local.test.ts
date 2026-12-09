/**
 * R: a call before a local function literal of its name does not bind that literal.
 *
 * `f <- function() { helper(); helper <- function() 2 }` calls the enclosing `helper` in R: the
 * local does not exist yet when the call runs. The call is bound outward instead.
 *
 * An earlier binding of the frame wins over the later literal: an earlier literal is the target,
 * and one with no definition node (a formal without a constant default, `helper <- identity`, a
 * `for` variable) leaves the call without an edge.
 *
 * Unchanged by design (the local stays the target): a local that precedes the call, and every
 * call whose run order is unknown (a loop body, `on.exit`, a `finally =` that is not the last
 * argument, a parameter default, braces of an NSE call, a formula, a closure of the frame). When
 * the enclosing definition is in ANOTHER file the call gets no edge: the resolver contract cannot
 * decline a local and continue to the global fallback.
 *
 * Fixture `r-call-before-local/` (no DESCRIPTION): callers `cN_f` in `R/cases.R`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import { readFileSync } from 'node:fs';
import { FIXTURES, getRelationships, runPipelineFromRepo } from './helpers.js';
import type { PipelineResult } from './helpers.js';

beforeAll(() => vi.stubEnv('GITNEXUS_WORKER_READY_TIMEOUT_MS', '60000'));
afterAll(() => vi.unstubAllEnvs());

let result: PipelineResult;
beforeAll(async () => {
  result = await runPipelineFromRepo(path.join(FIXTURES, 'r-call-before-local'), () => {});
}, 120000);

/** `target:reason:confidence` of every CALLS edge out of `source` in `file`, sorted. */
const edges = (source: string, file = 'R/cases.R'): string[] =>
  getRelationships(result, 'CALLS')
    .filter((e) => e.source === source && e.sourceFilePath === file)
    .map((e) => `${e.rel.targetId}:${e.rel.reason}:${e.rel.confidence}`)
    .sort();

const LOCAL = /^Function:R\/cases\.R:function\.[^:]+@\d+:\d+:local-call:0\.85$/;

describe('a call before the local function literal of its name', () => {
  it('c1 reaches the enclosing definition, not the later local', () => {
    expect(edges('c1_f')).toEqual(['Function:R/cases.R:helper:local-call:0.85']);
  });

  it('c14 in a test_that block reaches the enclosing same-file definition', () => {
    expect(edges('cases.R')).toContain('Function:R/cases.R:helper2:local-call:0.85');
    expect(edges('cases.R').filter((e) => /test_that\.helper2/.test(e))).toEqual([]);
  });

  it('c15 an infix call reaches the enclosing operator, not the later local', () => {
    expect(edges('c15_f')).toEqual(['Function:R/cases.R:`%+%`:local-call:0.85']);
  });

  it('c16/early/late: the enclosing name defined twice at top level keeps its position-aware pick', () => {
    const cases2 = edges('cases2.R', 'R/cases2.R').filter((e) => /:rpt/.test(e));
    expect(cases2).toHaveLength(2);
    expect(cases2.some((e) => e.startsWith('Function:R/cases2.R:rpt:'))).toBe(true);
    expect(cases2.some((e) => e.startsWith('Function:R/cases2.R:rpt@'))).toBe(true);
    expect(edges('c16_f', 'R/cases2.R')).toEqual([
      expect.stringMatching(/^Function:R\/cases2\.R:rpt@/),
    ]);
  });

  it('c17 with the enclosing definition in another file: no edge (documented limit)', () => {
    expect(edges('c17_f', 'R/cross.R')).toEqual([]);
  });
});

describe('an earlier binding of the frame decides before the later literal', () => {
  it('c4 two literals around the call: the earlier literal, by position', () => {
    // Graph ids carry 0-based rows.
    const row = readFileSync(path.join(FIXTURES, 'r-call-before-local/R/cases.R'), 'utf8')
      .split('\n')
      .indexOf('  helper <- function() 1');
    expect(row).toBeGreaterThan(0);
    expect(edges('c4_f')).toEqual([
      expect.stringMatching(new RegExp(`^Function:R/cases\\.R:function\\.helper@${row}:2:`)),
    ]);
  });

  it.each([
    ['c3 a formal of that name', 'c3_f'],
    ['c18 a formal with a NULL default', 'c18_f'],
    ['c19 a for variable', 'c19_f'],
    ['c20 literal, non-literal, call, literal', 'c20_f'],
    ['c27 a right-assigned literal', 'c27_f'],
  ])('%s: no edge', (_label, caller) => {
    expect(edges(caller)).toEqual([]);
  });

  it.each([
    ['c9 a last tryCatch finally', 'c9_f', 'cleanup'],
    ['c21 a formal with a constant default', 'c21_f', 'helper'],
    ['c22 the right-hand side of the call own assignment', 'c22_f', 'helper'],
    ['c23 a non-literal assignment after the call', 'c23_f', 'helper'],
    ['c25 force braces', 'c25_f', 'helper'],
    ['c26 expect_error braces', 'c26_f', 'helper'],
  ])('%s: the enclosing definition', (_label, caller, name) => {
    expect(edges(caller)).toContain(`Function:R/cases.R:${name}:local-call:0.85`);
    expect(edges(caller).filter((e) => LOCAL.test(e))).toEqual([]);
  });
});

describe('`assign` and `list2env` bindings around the call', () => {
  it('c28 an earlier assign literal is the target, not the later literal', () => {
    const row = readFileSync(path.join(FIXTURES, 'r-call-before-local/R/cases.R'), 'utf8')
      .split('\n')
      .indexOf('  assign("helper", function() 1)');
    expect(row).toBeGreaterThan(0);
    expect(edges('c28_f')).toEqual([
      expect.stringMatching(new RegExp(`^Function:R/cases\\.R:function\\.helper@${row}:2:`)),
    ]);
  });

  it.each([
    ['c29 an earlier list2env literal', 'c29_f'],
    ['c30 an assign that binds but defines nothing', 'c30_f'],
    ['c37 a with(list()) name', 'c37_f'],
  ])('%s: no edge', (_label, caller) => {
    expect(edges(caller)).toEqual([]);
  });

  it.each([
    ['c31 an assign after the call', 'c31_f'],
    ['c32 a loop with a later assign', 'c32_f'],
    ['c34 an unforced parameter default', 'c34_f'],
    ['c35 an argument of a function that ignores it', 'c35_f'],
    ['c36 an argument of a lazy function', 'c36_f'],
  ])('%s: the enclosing definition', (_label, caller) => {
    expect(edges(caller)).toContain('Function:R/cases.R:helper:local-call:0.85');
    expect(edges(caller).filter((e) => LOCAL.test(e))).toEqual([]);
  });
});

describe('a closure written before a later assign', () => {
  it('c33 keeps the link to the enclosing definition', () => {
    const row = readFileSync(path.join(FIXTURES, 'r-call-before-local/R/cases.R'), 'utf8')
      .split('\n')
      .findIndex((line) => line.startsWith('c33_f <-'));
    const targets = getRelationships(result, 'CALLS')
      .filter((e) => new RegExp(`\\.g@${row}:`).test(e.rel.sourceId))
      .map((e) => e.rel.targetId);
    expect(targets).toEqual(['Function:R/cases.R:helper']);
  });
});

describe('controls: the local stays the target (behaviour unchanged)', () => {
  it.each([
    ['c2 the local precedes the call', 'c2_f'],
    ['c5 for loop', 'c5_f'],
    ['c6 while loop', 'c6_f'],
    ['c7 repeat loop', 'c7_f'],
    ['c8 on.exit', 'c8_f'],
    ['c24 tryCatch finally written first', 'c24_f'],
    ['c10 parameter default', 'c10_f'],
    ['c11 braces of an NSE call', 'c11_f'],
    ['c12 closure of the frame', 'c12_f'],
    ['c13 formula', 'c13_f'],
  ])('%s', (_label, caller) => {
    const found = edges(caller);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(LOCAL);
  });
});
