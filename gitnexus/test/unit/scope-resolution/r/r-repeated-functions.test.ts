/**
 * The helper that groups a file's repeated top-level functions (the one grouping behind the id rule
 * and the call binding). ParsedFiles come from the real R extractor.
 */
import { describe, expect, it } from 'vitest';
import type { ParsedFile } from 'gitnexus-shared';
import { extractParsedFile } from '../../../../src/core/ingestion/scope-extractor-bridge.js';
import { rProvider } from '../../../../src/core/ingestion/languages/r.js';
import { rIsCallableVisibleFromCaller } from '../../../../src/core/ingestion/languages/r/scope-resolver.js';
import { populateClassOwnedMembers } from '../../../../src/core/ingestion/scope-resolution/scope/walkers.js';
import {
  isLaterRepeatedFunctionAt,
  moduleFunctionDefsByName,
  rRepeatedFunctionDefs,
  isShadowedRepeatedFunction,
  repeatedFunctionPositionKey,
  shadowedRepeatedFunctionIds,
} from '../../../../src/core/ingestion/languages/r/repeated-functions.js';

function parse(src: string, filePath = 'pkg/R/a.R'): ParsedFile {
  const parsed = extractParsedFile(rProvider, src, filePath);
  if (parsed === undefined) throw new Error(`no ParsedFile for ${filePath}`);
  populateClassOwnedMembers(parsed);
  return parsed;
}

/** Start lines (1-based) of each repeated name's definitions, in the helper's order. */
const lines = (parsed: ParsedFile): Record<string, number[]> =>
  Object.fromEntries(
    [...rRepeatedFunctionDefs(parsed)].map(([name, defs]) => [
      name,
      defs.map((d) => d.declarationRange!.startLine),
    ]),
  );

describe('rRepeatedFunctionDefs', () => {
  it('lists the later same-name Module-scope functions in file order', () => {
    const p = parse(['g <- function() 1', 'h <- function() 1', 'g <- function() 2'].join('\n'));
    expect(lines(p)).toEqual({ g: [1, 3] });
  });

  it('counts functions under if, for, braces and suppressWarnings as top level', () => {
    const p = parse(
      [
        'g <- function() 1',
        'if (TRUE) {',
        '  g <- function() 2',
        '}',
        'for (i in 1:2) g <- function() 3',
        '{',
        '  g <- function() 4',
        '}',
        'suppressWarnings({',
        '  g <- function() 5',
        '})',
      ].join('\n'),
    );
    expect(lines(p)).toEqual({ g: [1, 3, 5, 7, 10] });
  });

  it('ignores a function defined inside another function or a local() body', () => {
    const p = parse(
      [
        'g <- function() 1',
        'outer <- function() {',
        '  g <- function() 2',
        '  g()',
        '}',
        'local({',
        '  g <- function() 3',
        '})',
      ].join('\n'),
    );
    expect(lines(p)).toEqual({});
  });

  it('ignores a name bound once as a function and again as a value', () => {
    const p = parse(['w <- function() 1', 'w <- 5'].join('\n'));
    expect(lines(p)).toEqual({});
  });

  it('orders by source position, not by node id text', () => {
    const src = Array.from({ length: 15 }, (_, i) =>
      i === 1 || i === 10 || i === 14 ? 'g <- function() 1' : `# line ${i + 1}`,
    ).join('\n');
    const p = parse(src);
    expect(lines(p)).toEqual({ g: [2, 11, 15] });
    const ids = rRepeatedFunctionDefs(p)
      .get('g')!
      .map((d) => d.nodeId);
    // Lexical order of the ids would put line 11 before line 2.
    expect([...ids].sort()).not.toEqual(ids);
  });

  it('ignores an R6 method that shares the name of repeated top-level functions', () => {
    const p = parse(
      [
        'run <- function() 1',
        'S <- R6::R6Class("S", public = list(run = function() 2))',
        'run <- function() 3',
      ].join('\n'),
    );
    const groups = rRepeatedFunctionDefs(p).get('run')!;
    expect(groups.map((d) => d.declarationRange!.startLine)).toEqual([1, 3]);
    expect(groups.every((d) => d.ownerId === undefined && d.type === 'Function')).toBe(true);
  });

  it('keeps a backticked name under the spelling it was bound with', () => {
    const p = parse(['`%+%` <- function(a, b) a', '`%+%` <- function(a, b) b'].join('\n'));
    expect([...rRepeatedFunctionDefs(p).keys()]).toEqual(['`%+%`']);
  });

  it('reports nothing for a missing ParsedFile', () => {
    expect(rRepeatedFunctionDefs(undefined).size).toBe(0);
    expect(isLaterRepeatedFunctionAt(undefined, 0, 0)).toBe(false);
  });

  it('returns the same grouping on a second call', () => {
    const p = parse('g <- function() 1\ng <- function() 2');
    expect(rRepeatedFunctionDefs(p)).toBe(rRepeatedFunctionDefs(p));
  });
});

describe('moduleFunctionDefsByName', () => {
  it('lists every Function name, one-def names included, deduped by node id', () => {
    const p = parse(['a <- function() 1', 'b <- function() 1', 'a <- function() 2'].join('\n'));
    const moduleScope = p.scopes.find((s) => s.id === p.moduleScope)!;
    const byName = moduleFunctionDefsByName(moduleScope);
    expect(byName.get('a')?.length).toBe(2);
    expect(byName.get('b')?.length).toBe(1);
    for (const defs of byName.values()) {
      expect(new Set(defs.map((d) => d.nodeId)).size).toBe(defs.length);
    }
    expect(moduleFunctionDefsByName(moduleScope)).toBe(byName);
  });
});

describe('repeatedFunctionPositionKey and isLaterRepeatedFunctionAt', () => {
  const src = [
    'g <- function() 1', // row 0
    '',
    'h <- function() 1', // row 2
    'g <- function() 2; g <- function() 3', // row 3: columns 0 and 19
    '#',
    '#',
    '#',
    '#',
    '#',
    '#',
    'g <- function() 4', // row 10
  ].join('\n');
  const p = parse(src);

  it('uses 0-based rows and columns (a def on file line 11 is row 10)', () => {
    const defs = rRepeatedFunctionDefs(p).get('g')!;
    expect(defs.map(repeatedFunctionPositionKey)).toEqual(['0:0', '3:0', '3:19', '10:0']);
  });

  it('qualifies only the later definitions of a repeated name', () => {
    expect(isLaterRepeatedFunctionAt(p, 0, 0)).toBe(false);
    expect(isLaterRepeatedFunctionAt(p, 3, 0)).toBe(true);
    expect(isLaterRepeatedFunctionAt(p, 3, 19)).toBe(true);
    expect(isLaterRepeatedFunctionAt(p, 10, 0)).toBe(true);
  });

  it('declines a name defined once and a position that is no definition', () => {
    expect(isLaterRepeatedFunctionAt(p, 2, 0)).toBe(false);
    expect(isLaterRepeatedFunctionAt(p, 4, 0)).toBe(false);
    expect(isLaterRepeatedFunctionAt(p, 11, 0)).toBe(false);
  });

  it('declines a class and a class member that share a repeated function name', () => {
    const q = parse(
      [
        'run <- function() 1',
        'run <- function() 2',
        'S <- R6::R6Class("S", public = list(run = function() 3))',
        'S <- R6::R6Class("S", public = list(go = function() 4))',
      ].join('\n'),
    );
    expect(rRepeatedFunctionDefs(q).has('S')).toBe(false);
    expect(isLaterRepeatedFunctionAt(q, 1, 0)).toBe(true);
    expect(isLaterRepeatedFunctionAt(q, 2, 0)).toBe(false);
    expect(isLaterRepeatedFunctionAt(q, 3, 0)).toBe(false);
    // Neither the member's column nor the second class's start qualifies.
    expect(isLaterRepeatedFunctionAt(q, 2, 36)).toBe(false);
    expect(isLaterRepeatedFunctionAt(q, 3, 36)).toBe(false);
  });
});

describe('shadowed repeated functions', () => {
  const p = parse(
    ['g <- function() 1', 'h <- function() 1', 'g <- function() 2', 'g <- function() 3'].join('\n'),
  );
  const moduleScope = p.scopes.find((s) => s.id === p.moduleScope)!;
  const [first, second, last] = rRepeatedFunctionDefs(p).get('g')!;

  it('marks every definition of a repeated name but the last', () => {
    const shadowed = shadowedRepeatedFunctionIds(moduleScope);
    expect([...shadowed].sort()).toEqual([first.nodeId, second.nodeId].sort());
    expect(shadowed.has(last.nodeId)).toBe(false);
  });

  it('fails open when no scope data is available', () => {
    expect(isShadowedRepeatedFunction(first, undefined)).toBe(false);
    expect(rIsCallableVisibleFromCaller({ candidate: first } as never)).toBe(true);
    expect(rIsCallableVisibleFromCaller({ candidate: first, scopes: undefined } as never)).toBe(
      true,
    );
  });
});
