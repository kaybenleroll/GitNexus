/**
 * R: same-name definitions in one file.
 *
 * - Definitions inside the braces of a block scope (`test_that()`, `local()`, `describe()`/`it()`,
 *   `with()`, `within()`) get a node each, keyed by call name and source position like a local
 *   of a function body (`test_that.f@6:2`). Two `test_that()` blocks that each define `f` no
 *   longer share one node, so a call made by the second `f` is not attributed to the first.
 * - Class members (R6, S4) keep their owner-qualified ids inside block scopes.
 * - Same-name top-level functions get a node each: the first keeps the bare id (`g`), every later
 *   one is keyed by its source position (`g@10:0`). Same-name classes in one file still share the
 *   node of the FIRST definition (documented merge rule, `docs/languages/r-ingestion-gaps.md`).
 * - Braces evaluated in the caller's frame (`suppressWarnings({...})`) get no scope, so their
 *   definitions count as top level and get a node each too.
 * - Every later definition's id suffix equals its node's own position.
 * - Calls bind by run-time order: inside a function body (same file, another file, recursion) to
 *   the LAST definition; at top level (also inside `local()`/`test_that()` braces) to the nearest
 *   definition before the call, or the first when none precedes it. A name defined in both
 *   branches of an `if`/`else` binds to the later one, leaving the earlier node without callers.
 * - A block-local node of the same name in the file does not cost the repeated top-level
 *   definition its calls.
 *
 * Fixture `r-same-name-definitions/`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import { FIXTURES, getRelationships, runPipelineFromRepo, type PipelineResult } from './helpers.js';

beforeAll(() => vi.stubEnv('GITNEXUS_WORKER_READY_TIMEOUT_MS', '60000'));
afterAll(() => vi.unstubAllEnvs());

const T = 'tests/testthat';

let result: PipelineResult;
beforeAll(async () => {
  result = await runPipelineFromRepo(path.join(FIXTURES, 'r-same-name-definitions'), () => {});
}, 120000);

const nodesOf = (label: string, filePath: string) =>
  [...result.graph.iterNodes()].filter(
    (n) => n.label === label && n.properties.filePath === filePath,
  );
const ids = (label: string, filePath: string): string[] =>
  nodesOf(label, filePath)
    .map((n) => n.id)
    .sort();
const callsFrom = (sourceId: string): string[] =>
  getRelationships(result, 'CALLS')
    .filter((e) => e.rel.sourceId === sourceId)
    .map((e) => `${e.rel.targetId}:${e.rel.reason}`)
    .sort();

describe('R same-name definitions in block scopes', () => {
  const file = `${T}/test-namespace.R`;
  const first = `Function:${file}:test_that.f@1:2`;
  const second = `Function:${file}:test_that.f@6:2`;

  it('gives the same-named function of each test_that() block its own node', () => {
    expect(ids('Function', file)).toEqual([first, second].sort());
  });

  it('attributes the call to local_namespace() to the second f only', () => {
    expect(callsFrom(second)).toEqual([
      'Function:R/namespace.R:local_namespace:global-name-fallback',
    ]);
    expect(callsFrom(first)).toEqual([]);
  });

  it('gives block-local definitions of every block shape a node each', () => {
    expect(ids('Function', `${T}/test-shapes.R`)).toEqual(
      [
        `Function:${T}/test-shapes.R:local.h@1:2`,
        `Function:${T}/test-shapes.R:local.h@6:2`,
        // `testthat::` is not part of the prefix: the bare call name is.
        `Function:${T}/test-shapes.R:test_that.q@11:2`,
        `Function:${T}/test-shapes.R:test_that.q@16:2`,
        // Nested blocks compose their names.
        `Function:${T}/test-shapes.R:describe.it.h2@22:4`,
        `Function:${T}/test-shapes.R:describe.it.h2@26:4`,
        // A block inside a function body composes with the function's own name.
        `Function:${T}/test-shapes.R:function.local.inner_fn@33:4`,
        `Function:${T}/test-shapes.R:outer`,
        // Braces evaluated in the caller's frame get no scope: top-level definitions, so the
        // first keeps the bare id and the second takes its position.
        `Function:${T}/test-shapes.R:s`,
        `Function:${T}/test-shapes.R:s@43:2`,
      ].sort(),
    );
    const s = nodesOf('Function', `${T}/test-shapes.R`).find((n) => n.id.endsWith(':s'));
    expect(s?.properties.startLine).toBe(39);
  });

  it('keeps each call at its own block-local definition', () => {
    expect(callsFrom(`File:${T}/test-shapes.R`)).toEqual(
      [
        `Function:${T}/test-shapes.R:local.h@1:2:local-call`,
        `Function:${T}/test-shapes.R:local.h@6:2:local-call`,
        `Function:${T}/test-shapes.R:test_that.q@11:2:local-call`,
        `Function:${T}/test-shapes.R:test_that.q@16:2:local-call`,
        `Function:${T}/test-shapes.R:describe.it.h2@22:4:local-call`,
        `Function:${T}/test-shapes.R:describe.it.h2@26:4:local-call`,
      ].sort(),
    );
    expect(callsFrom(`Function:${T}/test-shapes.R:outer`)).toEqual([
      `Function:${T}/test-shapes.R:function.local.inner_fn@33:4:local-call`,
    ]);
  });
});

describe('R classes inside block scopes', () => {
  const file = `${T}/test-clone.R`;

  it('keeps one Class node and the owner-qualified member ids', () => {
    expect(ids('Class', file)).toEqual([`Class:${file}:AC`]);
    expect(nodesOf('Class', file)[0].properties.startLine).toBe(1);
    expect(ids('Method', file)).toEqual([`Method:${file}:AC.x#0`]);
    expect(ids('Property', file)).toEqual([`Property:${file}:AC.y`]);
    const owned = (type: string) =>
      getRelationships(result, type)
        .filter((e) => e.rel.sourceId === `Class:${file}:AC`)
        .map((e) => e.rel.targetId);
    expect(owned('HAS_METHOD')).toEqual([`Method:${file}:AC.x#0`]);
    expect(owned('HAS_PROPERTY')).toEqual([`Property:${file}:AC.y`]);
  });

  it('still resolves u$x() of every block to the method', () => {
    expect(callsFrom(`File:${file}`)).toEqual(Array(3).fill(`Method:${file}:AC.x#0:global`));
  });
});

describe('R same-name top-level definitions', () => {
  it('keeps one Class node for a repeated class (documented merge)', () => {
    expect(ids('Class', 'R/repeats.R')).toEqual(['Class:R/repeats.R:AC']);
    expect(nodesOf('Class', 'R/repeats.R')[0].properties.startLine).toBe(0);
  });

  it('gives each repeated top-level function its own node, the first keeping the bare id', () => {
    expect(ids('Function', 'R/repeats.R')).toEqual(
      [
        'Function:R/repeats.R:caller_one',
        'Function:R/repeats.R:caller_two',
        'Function:R/repeats.R:g',
        'Function:R/repeats.R:g@10:0',
        'Function:R/repeats.R:g@18:0',
        'Function:R/repeats.R:use_value',
      ].sort(),
    );
    expect(
      nodesOf('Function', 'R/repeats.R').find((n) => n.id.endsWith(':g'))?.properties.startLine,
    ).toBe(2);
  });

  it("keeps each later definition's id suffix equal to its node position", () => {
    const files = ['R/repeats.R', 'R/positions.R', `${T}/test-shapes.R`, `${T}/test-failclosed.R`];
    let checked = 0;
    for (const file of files) {
      for (const n of nodesOf('Function', file)) {
        const m = /@(\d+):(\d+)$/.exec(n.id);
        if (m === null) continue;
        checked++;
        // `startLine` is the 0-based row (the first `g` of repeats.R sits on row 2 and reads 2).
        expect([n.id, n.properties.startLine, n.properties.startColumn]).toEqual([
          n.id,
          Number(m[1]),
          Number(m[2]),
        ]);
      }
    }
    expect(checked).toBeGreaterThanOrEqual(14);
  });

  it('gives one-line and multi-line repeated definitions their own nodes', () => {
    expect(ids('Function', 'R/positions.R')).toEqual(
      [
        'Function:R/positions.R:g1',
        'Function:R/positions.R:g1@0:20',
        'Function:R/positions.R:mline',
        'Function:R/positions.R:mline@3:0',
      ].sort(),
    );
  });

  it('binds a top-level call to the definition that precedes it', () => {
    expect(callsFrom('File:R/repeats.R')).toEqual(
      [
        'Function:R/repeats.R:g:local-call',
        'Function:R/repeats.R:g@10:0:local-call',
        'Function:R/repeats.R:g@18:0:local-call',
      ].sort(),
    );
  });

  it('binds a call inside a function body to the last definition', () => {
    expect(callsFrom('Function:R/repeats.R:caller_one')).toEqual([
      'Function:R/repeats.R:g@18:0:local-call',
    ]);
    expect(callsFrom('Function:R/repeats.R:caller_two')).toEqual([
      'Function:R/repeats.R:g@18:0:local-call',
    ]);
  });

  it('binds a recursive call of an earlier definition to the last one, attributed to its own node', () => {
    expect(callsFrom('Function:R/repeats.R:g@10:0')).toEqual([
      'Function:R/repeats.R:g@18:0:local-call',
    ]);
    expect(callsFrom('Function:R/repeats.R:g')).toEqual([]);
  });

  it('makes no edge for a function passed as a value', () => {
    expect(callsFrom('Function:R/repeats.R:use_value')).toEqual([]);
  });

  it('binds a top-level call before the first definition to the first', () => {
    expect(ids('Function', 'R/early.R')).toEqual(
      ['Function:R/early.R:early', 'Function:R/early.R:early@2:0'].sort(),
    );
    expect(callsFrom('File:R/early.R')).toEqual(['Function:R/early.R:early:local-call']);
  });

  it('binds a call in a test_that block to the preceding definition', () => {
    const file = `${T}/test-binding.R`;
    expect(callsFrom(`File:${file}`)).toEqual(
      [`Function:${file}:bound:local-call`, `Function:${file}:bound@2:0:local-call`].sort(),
    );
  });

  it('binds a call from another file to the last definition', () => {
    expect(callsFrom('Function:R/other.R:cross')).toEqual([
      'Function:R/shared.R:shared@2:0:global-name-fallback',
    ]);
  });

  it('leaves a name defined once with its bare id and ordinary edge', () => {
    expect(callsFrom('Function:R/other.R:uses_lone')).toEqual([
      'Function:R/other.R:lone:local-call',
    ]);
  });

  it('gives a class member sharing the name of repeated functions no say in binding', () => {
    expect(ids('Function', 'R/members.R')).toEqual(
      [
        'Function:R/members.R:caller_run',
        'Function:R/members.R:run',
        'Function:R/members.R:run@2:0',
      ].sort(),
    );
    expect(ids('Method', 'R/members.R')).toEqual(['Method:R/members.R:S.run#0']);
    expect(callsFrom('Function:R/members.R:caller_run')).toEqual([
      'Function:R/members.R:run@2:0:local-call',
    ]);
  });

  it('pins the if/else alternative-definition limitation', () => {
    // Callers bind by static file order, so the earlier branch's node has no callers.
    expect(ids('Function', 'R/branches.R')).toEqual(
      [
        'Function:R/branches.R:pick',
        'Function:R/branches.R:pick@3:2',
        'Function:R/branches.R:use_pick',
      ].sort(),
    );
    expect(callsFrom('Function:R/branches.R:use_pick')).toEqual([
      'Function:R/branches.R:pick@3:2:local-call',
    ]);
    expect(callsFrom('File:R/branches.R')).toEqual(['Function:R/branches.R:pick@3:2:local-call']);
    const incoming = getRelationships(result, 'CALLS').filter(
      (e) => e.rel.targetId === 'Function:R/branches.R:pick',
    );
    expect(incoming).toEqual([]);
  });

  it('leaves no later definition without a caller where the fixture calls it', () => {
    // early.R is left out: its only call precedes the first definition, so the later node has none.
    const called = ['R/repeats.R', 'R/shared.R', 'R/members.R', `${T}/test-binding.R`];
    called.push(`${T}/test-failclosed.R`);
    for (const file of called) {
      for (const n of nodesOf('Function', file).filter((x) => /@\d+:\d+$/.test(x.id))) {
        const incoming = getRelationships(result, 'CALLS').filter((e) => e.rel.targetId === n.id);
        expect([n.id, incoming.length > 0]).toEqual([n.id, true]);
      }
    }
  });

  it('attaches the members of every same-name class to the merged node', () => {
    const owned = getRelationships(result, 'HAS_METHOD')
      .filter((e) => e.rel.sourceId === 'Class:R/repeats.R:AC')
      .map((e) => e.rel.targetId)
      .sort();
    expect(owned).toEqual([
      'Method:R/repeats.R:AC.x#0',
      'Method:R/repeats.R:AC.y#0',
      'Method:R/repeats.R:AC.z#0',
    ]);
  });

  it('gives a repeated top-level definition a node each next to a block-local one of the name', () => {
    const file = `${T}/test-failclosed.R`;
    expect(ids('Function', file)).toEqual(
      [
        `Function:${file}:caller_a`,
        `Function:${file}:caller_b`,
        `Function:${file}:g`,
        `Function:${file}:g@4:0`,
        `Function:${file}:local.g@9:2`,
      ].sort(),
    );
    // Calls inside functions reach the last definition.
    expect(callsFrom(`Function:${file}:caller_a`)).toEqual([`Function:${file}:g@4:0:local-call`]);
    expect(callsFrom(`Function:${file}:caller_b`)).toEqual([`Function:${file}:g@4:0:local-call`]);
    // The call inside the local() braces still reaches the block-local definition.
    expect(callsFrom(`File:${file}`)).toEqual([`Function:${file}:local.g@9:2:local-call`]);
  });
});
