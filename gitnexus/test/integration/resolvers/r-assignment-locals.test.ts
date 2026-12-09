/**
 * R: an ordinary assignment binds its name in the function's own frame, so a call of that name
 * inside the function no longer reaches a top-level function of the same name.
 * `f <- function(x) { helper <- identity; helper(x) }` calls the local `identity`, not `helper()`.
 *
 * The binding is flow-insensitive (a call before the assignment, or a conditional assignment, is
 * left unresolved: the name may or may not be bound there) and counts only values that can be a
 * function: a function literal is a real definition (it keeps resolving to itself) and a constant
 * is skipped by R at a call (it keeps reaching the outer function). `<<-` assigns outward and
 * binds nothing here.
 *
 * `assign("name", function...)` and `delayedAssign` define a local function (a graph node at the
 * call position); `assign`/`delayedAssign` of another value and `list2env(list(..), environment())`
 * bind a name only. A target environment, `inherits = TRUE`, a non-literal name or any other
 * `list2env` target bind nothing here. `with(list(..), expr)` binds the list's names inside `expr` only.
 *
 * Fixture `r-assignment-locals/scripts/d.R` (callers `dN_f`, N is the probe case of the review
 * repro) with a package `pkga` that exports its own `helper`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import { FIXTURES, getNodesForFile, getRelationships, runPipelineFromRepo } from './helpers.js';
import type { PipelineResult } from './helpers.js';

beforeAll(() => vi.stubEnv('GITNEXUS_WORKER_READY_TIMEOUT_MS', '60000'));
afterAll(() => vi.unstubAllEnvs());

const OUTER_HELPER = 'Function:scripts/d.R:helper';
const PKGA_HELPER = 'Function:pkga/R/a.R:helper';

let result: PipelineResult;
beforeAll(async () => {
  result = await runPipelineFromRepo(path.join(FIXTURES, 'r-assignment-locals'), () => {});
}, 120000);

/** Target ids of every CALLS edge out of `source` in the caller file, sorted. */
const targets = (source: string): string[] =>
  getRelationships(result, 'CALLS')
    .filter((e) => e.source === source && e.sourceFilePath === 'scripts/d.R')
    .map((e) => e.rel.targetId)
    .sort();

describe('a local assignment of a function-capable value binds the name', () => {
  it.each([
    ['d1 `<-` of an identifier', 'd1_f'],
    ['d2 `=`', 'd2_f'],
    ['d3 `<-` of a call result', 'd3_f'],
    ['d5 conditional assignment', 'd5_f'],
    ['d7 right assignment `->`', 'd7_f'],
  ])('%s: no edge to the outer helper', (_label, caller) => {
    expect(targets(caller)).not.toContain(OUTER_HELPER);
  });

  it('d3 keeps the edge to the function the right-hand side calls', () => {
    expect(targets('d3_f')).toEqual(['Function:scripts/d.R:some_fn']);
  });

  it('d16 a closure reading the enclosing function local does not reach the outer helper', () => {
    expect(targets('d16_g')).toEqual([]);
    expect(targets('d16_f')).toEqual([expect.stringContaining('d16_g')]);
  });

  it('d4 a call before the assignment is left unresolved (flow-insensitive, documented)', () => {
    expect(targets('d4_f')).toEqual([]);
  });
});

describe('controls: assignments that do not bind a callable local', () => {
  it('d6 a function literal is a real definition: the call reaches the inner function', () => {
    const edges = targets('d6_f');
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatch(/^Function:scripts\/d\.R:function\.helper@/);
  });

  it('d13 a constant is skipped by R at a call: the outer function stays the target', () => {
    expect(targets('d13_f')).toEqual([OUTER_HELPER]);
  });

  it('d15 `<<-` assigns outward and binds nothing here: the outer function stays the target', () => {
    expect(targets('d15_f')).toEqual([OUTER_HELPER]);
  });

  it('d9 a parameter keeps stopping the walk', () => {
    expect(targets('d9_f')).toEqual([]);
  });
});

describe('qualified calls inside a function that assigns the same name', () => {
  // The qualified hit outranks the lexical name claim (shared pass: free-call-fallback).
  it('d11 `pkga::helper(x)` binds the package function and nothing else', () => {
    expect(targets('d11_f')).toEqual([PKGA_HELPER]);
  });

  it('d17/d18 a parameter or a `for` variable of that name does not hide the qualified call either', () => {
    expect(targets('d17_f')).toEqual([PKGA_HELPER]);
    expect(targets('d18_f')).toEqual([PKGA_HELPER]);
  });

  it('d12 neither `pkga::missing(x)` (not exported) nor the shadowed bare `missing(x)` gets an edge', () => {
    expect(targets('d12_f')).toEqual([]);
  });
});

describe('assign(), delayedAssign() and list2env() bind a name in the frame (R-02)', () => {
  it.each([
    ['d19 assign("helper", identity)', 'd19_f'],
    ['d22 delayedAssign("helper", identity)', 'd22_f'],
    ['d23 list2env(list(helper = identity), environment())', 'd23_f'],
  ])('%s: a lexical name, so no edge to the outer helper', (_label, caller) => {
    expect(targets(caller)).toEqual([]);
  });

  it.each([
    ['d21 unbraced', 'd21_f'],
    ['d37 braced', 'd37_f'],
    ['d39 nested', 'd39_f'],
    ['d44 a function literal value', 'd44_f'],
    ['d47 base::with with named arguments', 'd47_f'],
  ])('%s: with(list(helper = ..), expr) hides the outer helper inside expr', (_label, caller) => {
    expect(targets(caller)).toEqual([]);
  });

  it.each([
    ['d36 a call after an unbraced with()', 'd36_f'],
    ['d38 a call after a braced with()', 'd38_f'],
    ['d40 a call after an inner with()', 'd40_f'],
    ['d41 with(df, ...)', 'd41_f'],
    ['d42 a constant', 'd42_f'],
    ['d43 an unnamed value', 'd43_f'],
    ['d45 another name in the list', 'd45_f'],
    ['d46 a call in the list itself', 'd46_f'],
  ])('%s: the outer helper stays the target', (_label, caller) => {
    expect(targets(caller)).toEqual([OUTER_HELPER]);
  });

  it('d20 local({ helper <- identity; helper(x) }): the braces are read as the function body, so no edge', () => {
    expect(targets('d20_f')).toEqual([]);
  });
});

describe('assign("name", function...) defines a local function', () => {
  const localNodes = () =>
    getNodesForFile(result, 'scripts/d.R').labelled.filter((q) => q === 'Function:helper');

  it('d24 the call binds the local node, not the outer helper', () => {
    const edges = targets('d24_f');
    expect(edges).toHaveLength(1);
    expect(edges[0]).not.toBe(OUTER_HELPER);
    expect(edges[0]).toMatch(/^Function:scripts\/d\.R:function\.helper@/);
  });

  it('the calls in the assigned function body are credited to the local, not the outer helper', () => {
    const local = targets('d24_f')[0] as string;
    const fromLocal = getRelationships(result, 'CALLS')
      .filter((e) => e.rel.sourceId === local)
      .map((e) => e.rel.targetId);
    expect(fromLocal).toEqual(['Function:scripts/d.R:some_fn']);
    const fromOuter = getRelationships(result, 'CALLS').filter(
      (e) => e.rel.sourceId === OUTER_HELPER,
    );
    expect(fromOuter).toEqual([]);
  });

  it('graph nodes: the outer helper, d6, d24, d25 and d26 only (d35 is `only_here`) (the excluded forms mint none)', () => {
    expect(localNodes()).toHaveLength(5);
  });

  it('d35 with no outer function of that name the call binds the assigned local', () => {
    const edges = targets('d35_f');
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatch(/^Function:scripts\/d\.R:function\.only_here@/);
  });

  it('d25 a call before the assign binds outward, not the later local', () => {
    expect(targets('d25_f')).toEqual([OUTER_HELPER]);
  });

  it('d26 delayedAssign of a function literal binds the local', () => {
    const edges = targets('d26_f');
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatch(/^Function:scripts\/d\.R:function\.helper@/);
  });

  it.each([
    ['d27 non-literal name', 'd27_f'],
    ['d28 envir =', 'd28_f'],
    ['d29 pos =', 'd29_f'],
    ['d30 inherits = TRUE', 'd30_f'],
    ['d31 delayedAssign eval.env =', 'd31_f'],
  ])('%s: no new binding, no graph node, the outer helper stays the target', (_label, caller) => {
    expect(targets(caller)).toEqual([OUTER_HELPER]);
  });

  it.each([
    ['d32 list2env with no envir', 'd32_f'],
    ['d33 list2env into new.env()', 'd33_f'],
    ['d34 list2env into envir = NULL', 'd34_f'],
    ['d23b list2env of a constant', 'd23b_f'],
  ])('%s binds nothing in this frame: the outer helper stays the target', (_label, caller) => {
    expect(targets(caller)).toEqual([OUTER_HELPER]);
  });
});

describe('a top-level assignment in the caller file (r-assignment-locals-module, R-02)', () => {
  let module: PipelineResult;
  beforeAll(async () => {
    module = await runPipelineFromRepo(path.join(FIXTURES, 'r-assignment-locals-module'), () => {});
  }, 120000);

  const guesses = (source: string, file: string): string[] =>
    getRelationships(module, 'CALLS')
      .filter((e) => e.source === source && e.sourceFilePath === file)
      .map((e) => `${e.rel.targetId}:${e.rel.reason}:${e.rel.confidence}`);

  it('a file-level function alias shadows the function in another file', () => {
    expect(guesses('d10_f', 'R/d2.R')).toEqual([]);
  });

  it('a constant permits R to continue looking for a callable', () => {
    expect(guesses('d14_f', 'R/d3.R')).toEqual(['Function:R/d1.R:helper:global-name-fallback:0.5']);
  });

  it('a local block owns its alias while sibling blocks can still reach the outer function', () => {
    expect(guesses('inside', 'R/d4.R')).toEqual([]);
    expect(guesses('outside', 'R/d4.R')).toEqual(['Function:R/d4.R:outer:local-call:0.85']);
  });
});
