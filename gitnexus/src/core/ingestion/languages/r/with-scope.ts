/**
 * `with(list(name = value), expr)` binds the list's names while `expr` runs, and nowhere else.
 * The names are lexical names of a block scope that spans `expr`: the braces of a braced `expr`
 * already are one (query.ts), and an unbraced `expr` gets one here. A call of such a name inside
 * `expr` therefore stops there and gets no edge; calls outside `expr`, the list's own values
 * included, resolve as before.
 */
import type { SyntaxNode } from '../../utils/ast-helpers.js';
import { isRConstantValue } from './assignment.js';
import { getRMatchedArgument, rArgumentName } from './naming-argument.js';

/** `with`'s formals, in order (base package). */
const WITH_FORMALS: readonly string[] = ['data', 'expr', '...'];

/** The bare name a call spells, for `f(..)` and `base::f(..)`; undefined for any other callee. */
function baseCalleeName(call: SyntaxNode): string | undefined {
  let callee = call.childForFieldName('function');
  if (callee?.type === 'namespace_operator') {
    if (callee.childForFieldName('lhs')?.text !== 'base') return undefined;
    callee = callee.childForFieldName('rhs');
  }
  return callee?.type === 'identifier' ? callee.text : undefined;
}

/** What `with(list(name = value, ...), expr)` binds, and where. */
export interface RWithListBinding {
  /** The `expr` argument's value: the only code that sees the names. */
  readonly expr: SyntaxNode;
  /** The names bound to a value that may be a function, as written. Never empty. */
  readonly names: readonly string[];
}

/**
 * The names `with(list(a = .., b = ..), expr)` binds while `expr` is evaluated, or null when it
 * binds none there. Only a literal `list()` call as `data` names them; a constant is skipped, as R
 * skips a non-function at a call. A call on the right of a pipe takes its `data` from the pipe, so
 * its first argument is not `data`.
 */
export function rWithListBinding(call: SyntaxNode): RWithListBinding | null {
  if (call.type !== 'call' || baseCalleeName(call) !== 'with') return null;
  const pipe = call.parent;
  if (
    pipe?.type === 'binary_operator' &&
    pipe.childForFieldName('rhs')?.id === call.id &&
    ['|>', '%>%'].includes(pipe.childForFieldName('operator')?.text ?? '')
  ) {
    return null;
  }
  const list = call.childForFieldName('arguments');
  if (list === null) return null;
  const data = getRMatchedArgument(list, WITH_FORMALS, 'data')?.childForFieldName('value');
  const expr = getRMatchedArgument(list, WITH_FORMALS, 'expr')?.childForFieldName('value') ?? null;
  if (expr === null || data?.type !== 'call' || baseCalleeName(data) !== 'list') return null;
  const names: string[] = [];
  for (const argument of data.childForFieldName('arguments')?.namedChildren ?? []) {
    if (argument.type !== 'argument') continue;
    const name = argument.childForFieldName('name');
    const value = argument.childForFieldName('value');
    if (name === null || value === null || value.type === 'null' || isRConstantValue(value)) {
      continue;
    }
    if (rArgumentName(name).length > 0) names.push(rArgumentName(name));
  }
  return names.length > 0 ? { expr, names } : null;
}

/** A raw query match, as far as this module reads it. */
interface RawMatch {
  readonly captures: readonly { readonly name: string; readonly node: SyntaxNode }[];
}

export interface RWithScopes {
  /** The names bound in each `expr` node, by node id. */
  readonly names: ReadonlyMap<number, readonly string[]>;
  /** The unbraced `expr` nodes, which need a block scope of their own. */
  readonly unbraced: readonly SyntaxNode[];
}

/** Whether a sorted list of offsets has one in `[from, to)`. */
function hasOffsetWithin(sorted: readonly number[], from: number, to: number): boolean {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid] < from) low = mid + 1;
    else high = mid;
  }
  return low < sorted.length && sorted[low] < to;
}

/**
 * The scopes the file's `with(list(..), expr)` calls need. An unbraced `expr` that is a function,
 * or that holds a named definition, gets none: the definition's graph node is keyed by the
 * enclosing frame, so a new scope around it would separate the two. Linear in the matches, apart
 * from the sort of the definition offsets.
 */
export function rWithListScopes(matches: readonly RawMatch[]): RWithScopes {
  const names = new Map<number, readonly string[]>();
  const candidates: SyntaxNode[] = [];
  const definitions: number[] = [];
  for (const match of matches) {
    for (const { name, node } of match.captures) {
      if (name === 'declaration.function') definitions.push(node.startIndex);
      if (!name.startsWith('reference.call') || node.type !== 'call') continue;
      const binding = rWithListBinding(node);
      if (binding === null) continue;
      names.set(binding.expr.id, binding.names);
      candidates.push(binding.expr);
    }
  }
  definitions.sort((a, b) => a - b);
  const unbraced = candidates.filter(
    (expr) =>
      expr.type !== 'braced_expression' &&
      expr.type !== 'function_definition' &&
      !hasOffsetWithin(definitions, expr.startIndex, expr.endIndex),
  );
  return { names, unbraced };
}
