/**
 * `assign("lit", function...)` and `delayedAssign("lit", function...)` define a function in the
 * frame they run in. The scope query and the legacy `R_QUERIES` pattern share one post-filter
 * (`rAssignCallBinding`), so a call that binds elsewhere (a target environment, `inherits = TRUE`)
 * or whose name is not a literal yields neither a scope definition nor a graph node. The scope
 * definition's anchor is the call, the same start position as the graph node's.
 */
import { describe, expect, it } from 'vitest';
import type { ParsedFile } from 'gitnexus-shared';
import { extractParsedFile } from '../../../../src/core/ingestion/scope-extractor-bridge.js';
import { rProvider } from '../../../../src/core/ingestion/languages/r.js';
import { rLexicalAssignedNames } from '../../../../src/core/ingestion/languages/r/assignment.js';
import { getRParser } from '../../../../src/core/ingestion/languages/r/query.js';

const parse = (source: string): ParsedFile => {
  const file = extractParsedFile(rProvider, source, 'R/a.R');
  if (file === undefined) throw new Error('no ParsedFile');
  return file;
};

const functionDefs = (source: string): string[] =>
  parse(source)
    .localDefs.filter((d) => d.type === 'Function')
    .map((d) => d.qualifiedName ?? '')
    .sort();

const frameNames = (source: string): string[] => {
  const tree = getRParser().parse(source);
  const fn = tree.rootNode.descendantsOfType('function_definition')[0];
  if (fn === undefined) throw new Error('no function');
  return [...rLexicalAssignedNames(fn)].sort();
};

describe('assign()/delayedAssign() with a function literal', () => {
  it('mint a scope definition anchored on the call', () => {
    const file = parse('f <- function() {\n  assign("helper", function() 1)\n}\n');
    const def = file.localDefs.find((d) => d.qualifiedName?.endsWith('helper'));
    expect(def?.type).toBe('Function');
    expect(def?.nodeId).toMatch(/#2:2:/);
  });

  it('also for delayedAssign and named arguments', () => {
    expect(functionDefs('f <- function() delayedAssign("h", function() 1)\n')).toEqual(
      expect.arrayContaining([expect.stringMatching(/h$/)]),
    );
    expect(functionDefs('f <- function() assign(x = "h", value = function() 1)\n')).toEqual(
      expect.arrayContaining([expect.stringMatching(/h$/)]),
    );
  });

  it.each([
    ['envir =', 'assign("h", function() 1, envir = e)'],
    ['pos =', 'assign("h", function() 1, pos = 1)'],
    ['positional pos', 'assign("h", function() 1, 1)'],
    ['inherits = TRUE', 'assign("h", function() 1, inherits = TRUE)'],
    ['eval.env', 'delayedAssign("h", function() 1, eval.env = e)'],
    ['assign.env', 'delayedAssign("h", function() 1, assign.env = e)'],
    ['non-literal name', 'assign(nm, function() 1)'],
  ])('mint nothing for %s', (_label, call) => {
    expect(functionDefs(`f <- function() { ${call} }\n`)).toEqual(['f']);
  });
});

describe('lexical names read from calls', () => {
  it('assign/delayedAssign of a non-function value and list2env into environment()', () => {
    expect(
      frameNames('f <- function() { assign("a", identity); delayedAssign("b", g()) }'),
    ).toEqual(['a', 'b']);
    expect(
      frameNames('f <- function() list2env(list(a = identity, b = function() 1), environment())'),
    ).toEqual(['a', 'b']);
    expect(frameNames('f <- function() list2env(list(a = g()), envir = environment())')).toEqual([
      'a',
    ]);
  });

  it.each([
    ['no envir', 'list2env(list(a = identity))'],
    ['NULL envir', 'list2env(list(a = identity), envir = NULL)'],
    ['variable envir', 'list2env(list(a = identity), e)'],
    ['new.env()', 'list2env(list(a = identity), new.env())'],
    ['envir with arguments', 'list2env(list(a = identity), environment(g))'],
    ['x not a list() call', 'list2env(xs, environment())'],
    ['assign envir', 'assign("a", identity, envir = e)'],
    ['assign non-literal name', 'assign(nm, identity)'],
    ['assign a constant', 'assign("a", 1)'],
    ['assign NULL', 'assign("a", NULL)'],
    ['delayedAssign a constant', 'delayedAssign("a", "x")'],
    ['list2env of constants', 'list2env(list(a = 2, b = "x", c = -1, d = NULL), environment())'],
    ['delayedAssign eval.env', 'delayedAssign("a", g(), eval.env = e)'],
  ])('bind nothing for %s', (_label, call) => {
    expect(frameNames(`f <- function() { ${call} }`)).toEqual([]);
  });
});

describe('where an assign() call has to be written to bind in the frame', () => {
  const run = (body: string): { defines: boolean; names: string[] } => {
    const source = `f <- function() { ${body} }\n`;
    return {
      defines: functionDefs(source).length > 1,
      names: frameNames(source),
    };
  };
  const A = 'assign("h", function() 1)';

  it.each([
    A,
    `{ ${A} }`,
    `if (x) ${A}`,
    `if (x) 1 else ${A}`,
    `for (i in 1) ${A}`,
    `while (x) { ${A} }`,
    `repeat { ${A} }`,
    `force(${A})`,
    `base::identity(${A})`,
    `invisible(${A})`,
    `system.time(${A})`,
    `suppressWarnings({ ${A} })`,
    `suppressMessages(expr = ${A})`,
    `try(${A}, silent = TRUE)`,
    `tryCatch(${A}, error = stop)`,
    `tryCatch(1, finally = ${A})`,
    `testthat::expect_error({ ${A} })`,
    `expect_silent(${A})`,
    `withr::with_options(list(), ${A})`,
    `withr::with_seed(1, ${A})`,
    `withr::with_tempdir(${A})`,
    `with_envvar(c(A = "1"), ${A})`,
  ])('defines a local: %s', (body) => {
    expect(run(body)).toEqual({ defines: true, names: [] });
  });

  it.each([
    `x <- ${A}`,
    `${A} -> x`,
    `ok && ${A}`,
    `!${A}`,
    `(${A})`,
    `return(${A})`,
    `print(${A})`,
    `stopifnot(${A})`,
    `switch(k, a = ${A})`,
    `list(${A})`,
    `c(${A})`,
    `utils::capture.output(${A})`,
    `withCallingHandlers(${A})`,
  ])('binds the name only: %s', (body) => {
    expect(run(body).defines).toBe(false);
    expect(run(body).names).toContain('h');
  });

  it.each([
    `local(${A})`,
    `quote(${A})`,
    `evalq(${A}, e)`,
    `with(e, ${A})`,
    `on.exit(${A})`,
    `never(${A})`,
    `testthat::force(${A})`,
    `pkg::suppressWarnings(${A})`,
    `withr::with_tempfile("p", ${A})`,
    `with_options(${A})`,
    `tryCatch(1, error = ${A})`,
    `if (FALSE) { ${A} }`,
    `y ~ ${A}`,
    `${A} |> force()`,
    `local({ ${A} }, envir = e)`,
  ])('binds nothing: %s', (body) => {
    const found = run(body);
    expect(found.defines).toBe(false);
    expect(found.names).not.toContain('h');
  });

  it('a parameter default binds nothing', () => {
    expect(functionDefs(`f <- function(x = ${A}) x\n`)).toEqual(['f']);
  });

  it.each([
    `local({ ${A} })`,
    `base::local({ ${A} })`,
    `testthat::test_that("t", { ${A} })`,
    `with(list(a = 1), { ${A} })`,
  ])('a block is its own frame: %s defines there', (body) => {
    const found = run(body);
    expect(found.defines).toBe(true);
    expect(found.names).toEqual([]);
  });

  it('stays linear for many calls and deep nesting', () => {
    const many = Array.from({ length: 4000 }, (_, i) => `assign("h${i}", function() 1)`);
    const deep = `${'force('.repeat(400)}${A}${')'.repeat(400)}`;
    const started = performance.now();
    expect(functionDefs(`f <- function() {\n${many.join('\n')}\n${deep}\n}\n`)).toHaveLength(4002);
    expect(performance.now() - started).toBeLessThan(20000);
  });
});
