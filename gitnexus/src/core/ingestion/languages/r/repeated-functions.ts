import type { ParsedFile, ReferenceSite, Scope, ScopeId, SymbolDefinition } from 'gitnexus-shared';
import type { UnqualifiedCallResolution } from '../../scope-resolution/contract/scope-resolver.js';
import type { ScopeResolutionIndexes } from '../../model/scope-resolution-indexes.js';
import { findAllCallableBindingsInScope } from '../../scope-resolution/scope/walkers.js';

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

const shadowedByModuleScope = new WeakMap<Scope, ReadonlySet<string>>();

/**
 * The node ids of the top-level function definitions of `moduleScope` that a later definition of
 * the same name in the same file replaces: every definition of a repeated name except the last.
 */
export function shadowedRepeatedFunctionIds(moduleScope: Scope): ReadonlySet<string> {
  const cached = shadowedByModuleScope.get(moduleScope);
  if (cached !== undefined) return cached;
  const ids = new Set<string>();
  for (const defs of moduleFunctionDefsByName(moduleScope).values()) {
    for (let i = 0; i < defs.length - 1; i++) ids.add(defs[i].nodeId);
  }
  shadowedByModuleScope.set(moduleScope, ids);
  return ids;
}

/**
 * The `isCallableVisibleFromCaller` clause for repeated functions: false for a top-level function
 * a later same-file definition of its name replaces, so the cross-file name guess is left with the
 * last definition. Fails open (visible) when no scope data is available.
 */
export function isShadowedRepeatedFunction(
  candidate: SymbolDefinition,
  scopes: ScopeResolutionIndexes | undefined,
): boolean {
  if (scopes === undefined || candidate.type !== 'Function' || candidate.ownerId !== undefined) {
    return false;
  }
  const moduleId = scopes.moduleScopes.get(candidate.filePath);
  const moduleScope = moduleId === undefined ? undefined : scopes.scopeTree.getScope(moduleId);
  return (
    moduleScope !== undefined && shadowedRepeatedFunctionIds(moduleScope).has(candidate.nodeId)
  );
}

function rangeStartsBefore(
  a: { readonly startLine: number; readonly startCol: number },
  b: { readonly startLine: number; readonly startCol: number },
): boolean {
  return a.startLine < b.startLine || (a.startLine === b.startLine && a.startCol < b.startCol);
}

/**
 * The `resolveUnqualifiedCall` hook for a free call of a name its file defines at top level more
 * than once. R rebinds the name at run time, so the definition a call reaches depends on when it
 * runs: a call inside any function body runs later than every top-level definition and reaches
 * the LAST one in file order; a call at top level (including braces such as `local()` and
 * `test_that()`) reaches the nearest definition that precedes it, and a call before the first
 * definition reaches the first. Returns `undefined` (the shared lookup decides) for names defined
 * once and whenever a nearer scope binds the name (a call before such a nearer local definition is
 * `resolveLocalCallBeforeDefinition`'s, chained after this hook).
 */
export function resolveRepeatedFunctionCall(
  site: ReferenceSite,
  scopes: ScopeResolutionIndexes,
): UnqualifiedCallResolution | undefined {
  const start = site.atRange;
  if (start === undefined) return undefined;
  let moduleScope: Scope | undefined;
  let insideFunction = false;
  for (
    let scope = scopes.scopeTree.getScope(site.inScope);
    scope !== undefined;
    scope = scope.parent === null ? undefined : scopes.scopeTree.getScope(scope.parent)
  ) {
    if (scope.kind === 'Module') {
      moduleScope = scope;
      break;
    }
    if (scope.kind === 'Function') insideFunction = true;
  }
  if (moduleScope === undefined) return undefined;
  const byName = moduleFunctionDefsByName(moduleScope);
  const group = byName.get(site.name) ?? byName.get(`\`${site.name}\``);
  if (group === undefined || group.length < 2) return undefined;
  const visible = findAllCallableBindingsInScope(site.inScope as ScopeId, site.name, scopes, {
    position: start,
    purpose: 'value',
    callee: true,
  });
  const groupIds = new Set(group.map((def) => def.nodeId));
  if (visible.length < 2 || !visible.every((def) => groupIds.has(def.nodeId))) return undefined;
  return { kind: 'resolved', definition: pickRepeatedModuleDef(group, start, insideFunction) };
}

/**
 * The definition a call reaches among the `group` of a name defined at top level more than once
 * (in file order): the last one for a call inside a function body, otherwise the nearest one
 * that precedes the call, or the first when the call precedes them all.
 */
export function pickRepeatedModuleDef(
  group: readonly SymbolDefinition[],
  start: { readonly startLine: number; readonly startCol: number },
  insideFunction: boolean,
): SymbolDefinition {
  if (insideFunction) return group[group.length - 1];
  let chosen = group[0];
  for (const def of group) {
    const range = def.declarationRange;
    if (range === undefined || !rangeStartsBefore(range, start)) break;
    chosen = def;
  }
  return chosen;
}
