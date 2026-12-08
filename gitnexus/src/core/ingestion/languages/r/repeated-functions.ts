import type { ParsedFile, Scope, SymbolDefinition } from 'gitnexus-shared';

/**
 * The top-level functions a file defines more than once, read from one place.
 *
 * R has no declaration to merge: `g <- function() 1` written twice at top level rebinds `g`.
 * The id rule that names each definition's node and the resolver that picks the definition a
 * call reaches must agree on which names count as repeated and in which order their definitions
 * come, so both read the grouping built here.
 *
 * The grouping comes from the Module scope's `local` bindings rather than from the syntax tree:
 * those bindings already encode what top level means for R. A definition under `if`, `for`,
 * braces or `suppressWarnings({...})` counts (none of them opens a scope), while one inside a
 * function body or a block-scope call such as `local({...})` is owned by that inner scope and
 * does not.
 */

/** A def's 1-based start line and 0-based start column, the only position data the helper reads. */
function startOf(def: SymbolDefinition): { line: number; col: number } | undefined {
  const range = def.declarationRange;
  return range === undefined ? undefined : { line: range.startLine, col: range.startCol };
}

const byModuleScope = new WeakMap<Scope, ReadonlyMap<string, readonly SymbolDefinition[]>>();

/**
 * The unowned top-level Function definitions bound in `moduleScope`, grouped by the name they are
 * bound under (a backticked name keeps its backticks) and sorted by source position, so index 0
 * is the first definition in file order. Every name with a Function binding has an entry, one-def
 * names included. A def appears once however many refs carry it, and a def without a source range
 * cannot be placed and is left out.
 */
export function moduleFunctionDefsByName(
  moduleScope: Scope,
): ReadonlyMap<string, readonly SymbolDefinition[]> {
  const cached = byModuleScope.get(moduleScope);
  if (cached !== undefined) return cached;
  const grouped = new Map<string, readonly SymbolDefinition[]>();
  for (const [name, refs] of moduleScope.bindings) {
    const seen = new Set<string>();
    const placed: { def: SymbolDefinition; line: number; col: number }[] = [];
    for (const ref of refs) {
      const def = ref.def;
      if (ref.origin !== 'local' || def.type !== 'Function' || def.ownerId !== undefined) continue;
      const start = startOf(def);
      if (start === undefined || seen.has(def.nodeId)) continue;
      seen.add(def.nodeId);
      placed.push({ def, ...start });
    }
    if (placed.length === 0) continue;
    placed.sort((a, b) => a.line - b.line || a.col - b.col);
    const defs = placed.map((p) => p.def);
    grouped.set(name, defs);
  }
  byModuleScope.set(moduleScope, grouped);
  return grouped;
}

const repeatedByParsed = new WeakMap<
  ParsedFile,
  ReadonlyMap<string, readonly SymbolDefinition[]>
>();
const NONE: ReadonlyMap<string, readonly SymbolDefinition[]> = new Map();

/**
 * The names `parsed` binds to more than one top-level function, each with its definitions in file
 * order. Empty when the file has no scope data (`undefined`, or no Module scope), so a caller
 * falls back to treating every name as defined once.
 */
export function rRepeatedFunctionDefs(
  parsed: ParsedFile | undefined,
): ReadonlyMap<string, readonly SymbolDefinition[]> {
  if (parsed === undefined) return NONE;
  const cached = repeatedByParsed.get(parsed);
  if (cached !== undefined) return cached;
  const moduleScope = parsed.scopes.find((s) => s.id === parsed.moduleScope);
  let repeated = NONE;
  if (moduleScope !== undefined) {
    const picked = new Map<string, readonly SymbolDefinition[]>();
    for (const [name, defs] of moduleFunctionDefsByName(moduleScope)) {
      if (defs.length > 1) picked.set(name, defs);
    }
    repeated = picked;
  }
  repeatedByParsed.set(parsed, repeated);
  return repeated;
}

/**
 * The position key of a definition in the 0-based `row:column` form the id rule receives from the
 * worker (tree-sitter `startPosition`). A def's range is 1-based in its line, so this is the one
 * place that converts.
 */
export function repeatedFunctionPositionKey(def: SymbolDefinition): string | undefined {
  const start = startOf(def);
  return start === undefined ? undefined : `${start.line - 1}:${start.col}`;
}

/**
 * Whether the definition starting at 0-based `row`/`column` is a later definition (not the first
 * in file order) of a name the file defines at top level more than once. The first definition
 * keeps the bare id; every later one is the one that takes a position-qualified id.
 */
export function isLaterRepeatedFunctionAt(
  parsed: ParsedFile | undefined,
  row: number,
  column: number,
): boolean {
  const key = `${row}:${column}`;
  for (const defs of rRepeatedFunctionDefs(parsed).values()) {
    for (let i = 1; i < defs.length; i++) {
      if (repeatedFunctionPositionKey(defs[i]) === key) return true;
    }
  }
  return false;
}
