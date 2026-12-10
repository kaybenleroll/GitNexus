import type { ReferenceSite, Scope, ScopeId, SymbolDefinition } from 'gitnexus-shared';
import type { SyntaxNode } from '../../utils/ast-helpers.js';
import type { UnqualifiedCallResolution } from '../../scope-resolution/contract/scope-resolver.js';
import type { ScopeResolutionIndexes } from '../../model/scope-resolution-indexes.js';
import { lookupNameClaim } from '../../scope-resolution/scope/walkers.js';
import { R_BLOCK_SCOPE_CALLS } from './block-scope.js';
import {
  isLexicalAssignment,
  isRConstantValue,
  rAssignmentBase,
  rBoundName,
} from './assignment.js';
import { rBareName } from './bare-name.js';
import { rEagerWrapperOf } from './eager-wrappers.js';
import {
  rAssignBindsName,
  rAssignCallBinding,
  rAssignMintsDefinition,
  rList2EnvBindings,
  plainStringText,
} from './naming-argument.js';
import { rAliasWriteBindings, rEnvironmentAliases, rUnmodelledBindings } from './frame-bindings.js';
import { moduleFunctionDefsByName, pickRepeatedModuleDef } from './repeated-functions.js';

/**
 * A call before the local function it names: `helper(); helper <- function() 2`. R looks `helper`
 * up when the call runs, so a call that runs before the assignment reaches the enclosing binding,
 * not the later local. The shared lookup is flow-insensitive for R and binds the local wherever
 * the call sits; the hook here (`resolveLocalCallBeforeDefinition`) declines that for the calls
 * where textual order is also run order, and leaves every other call to the shared lookup.
 *
 * The hook has no syntax tree, and R's `for`, `while` and `repeat` open no scope, so the calls
 * whose run order differs from their textual order (a loop body runs again after the definition,
 * deferred code runs later) are recorded while the tree is at hand: `rOrderUnsafeCallKeys` runs
 * in the capture pass and the result travels as part of the file's capture side channel.
 *
 * The same channel carries the bindings that may hold a function but have no definition node
 * (`rUnknownBindings`): the hook reads them by position, so only a binding made BEFORE a call can
 * keep that call from reaching a local literal or the enclosing definition.
 */

/** Calls whose arguments R evaluates later than the call (or never), or as unevaluated code. */
const DEFERRED_CALLEES: ReadonlySet<string> = new Set([
  'on.exit',
  'defer',
  'defer_parent',
  'deferred_run',
  'quote',
  'bquote',
  'substitute',
  'expression',
  'reactive',
  'observe',
  'observeEvent',
  'eventReactive',
  'isolate',
]);

/**
 * Callees whose braced argument evaluates in place, in order (besides the block-scope calls, the
 * `with_*` family and the eager wrappers of `eager-wrappers.ts`).
 */
const IN_PLACE_BRACED_CALLEES: ReadonlySet<string> = new Set([
  ...R_BLOCK_SCOPE_CALLS,
  'suppressWarnings',
  'suppressMessages',
  'invisible',
]);

/** The bare callee name of `call` (`pkg::f` gives `f`), or `undefined` for any other callee. */
function calleeName(call: SyntaxNode): string | undefined {
  let callee = call.childForFieldName('function');
  if (callee?.type === 'namespace_operator') callee = callee.childForFieldName('rhs');
  return callee?.type === 'identifier' ? callee.text : undefined;
}

/** Whether `argument` is the last argument of its list. */
function isLastArgument(argument: SyntaxNode): boolean {
  const args = argument.parent?.namedChildren.filter((c) => c.type === 'argument') ?? [];
  return args[args.length - 1]?.id === argument.id;
}

/** Whether the argument `argument` of its call is evaluated out of textual order. */
function isDeferredArgument(argument: SyntaxNode): boolean {
  const list = argument.parent;
  const call = list?.parent;
  if (list?.type !== 'arguments' || call?.type !== 'call') return false;
  const callee = calleeName(call);
  if (callee === undefined) return false;
  if (DEFERRED_CALLEES.has(callee) || callee.startsWith('render')) return true;
  const label = argument.childForFieldName('name')?.text;
  // R runs `finally` after `expr` wherever it is written, so only a last one is in written order.
  if (callee === 'tryCatch' || callee === 'try') {
    return label === 'finally' && !isLastArgument(argument);
  }
  if (callee === 'delayedAssign') {
    if (label !== undefined) return label === 'value';
    return list.namedChildren.filter((c) => c.type === 'argument').indexOf(argument) === 1;
  }
  const value = argument.childForFieldName('value');
  return (
    value?.type === 'braced_expression' &&
    !IN_PLACE_BRACED_CALLEES.has(callee) &&
    !callee.startsWith('with_') &&
    rEagerWrapperOf(call) === undefined
  );
}

/** The `line:column` key of a call anchor, as the reference site's `atRange` start spells it. */
const positionKey = (node: SyntaxNode): string =>
  `${node.startPosition.row + 1}:${node.startPosition.column}`;

/**
 * The `line:column` keys of every call anchor under `root` whose run order may differ from its
 * textual order: any call below a `for`/`while`/`repeat`, a parameter default, a formula (`~`),
 * an argument of a deferred-evaluation callee (`on.exit`, `defer`, `quote`, `reactive`,
 * `observe`, `render*`, a `tryCatch(finally =)` that is not the last argument, the value of
 * `delayedAssign`), or a braced argument of a call that is neither a block-scope call nor
 * transparent (`withr::with_*` and the eager wrappers, such as `suppressWarnings` or `force`). The whole subtree under such a node is flagged. One linear pass
 * with an explicit stack; no `.parent` walk per call.
 */
export function rOrderUnsafeCallKeys(root: SyntaxNode): Set<string> {
  const keys = new Set<string>();
  const pending: { node: SyntaxNode; unsafe: boolean }[] = [{ node: root, unsafe: false }];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const { node, unsafe } = item;
    if (unsafe && (node.type === 'call' || node.type === 'binary_operator')) {
      keys.add(positionKey(node));
    }
    const opensUnsafe =
      node.type === 'for_statement' ||
      node.type === 'while_statement' ||
      node.type === 'repeat_statement' ||
      ((node.type === 'binary_operator' || node.type === 'unary_operator') &&
        node.childForFieldName('operator')?.type === '~') ||
      (node.type === 'argument' && isDeferredArgument(node));
    const defaultValue = node.type === 'parameter' ? node.childForFieldName('default') : null;
    for (const child of node.namedChildren) {
      pending.push({
        node: child,
        unsafe: unsafe || opensUnsafe || (defaultValue !== null && child.id === defaultValue.id),
      });
    }
  }
  return keys;
}

const orderUnsafeByFile = new Map<string, ReadonlySet<string>>();

/** Record the order-unsafe call keys of `filePath`, replacing an earlier parse's record. */
export function recordROrderUnsafeCalls(filePath: string, keys: ReadonlySet<string>): void {
  if (keys.size === 0) orderUnsafeByFile.delete(filePath);
  else orderUnsafeByFile.set(filePath, keys);
}

/** The recorded order-unsafe call keys of `filePath`, if any. */
export function rOrderUnsafeCallsOf(filePath: string): ReadonlySet<string> | undefined {
  return orderUnsafeByFile.get(filePath);
}

/** A binding of `name` that may hold a function and has no definition node. */
export interface RUnknownBinding {
  /** `line:column` start of the owning function, block braces or `with` expression. */
  readonly frame: string;
  /** The bound name, without backticks. */
  readonly name: string;
  /** Where the binding is complete: the end of the construct, or the frame start for a formal. */
  readonly line: number;
  readonly col: number;
}

type Binding = { readonly name: string; readonly at: SyntaxNode['startPosition'] };

const NONE: ReadonlySet<string> = new Set();

/** The names function literals define, and the `assign` calls among those definitions. */
interface Definitions {
  readonly names: Set<string>;
  readonly assignCalls: string[];
}

/** The bindings an `assign`, `delayedAssign` or `list2env` call makes without a definition node. */
function callBindingsOf(
  call: SyntaxNode,
  defined: Definitions,
  aliases: ReadonlySet<string>,
): readonly Binding[] {
  const binding = rAssignCallBinding(call);
  const entries =
    binding === null ? [...rList2EnvBindings(call), ...rUnmodelledBindings(call, aliases)] : [];
  if ((binding === null && entries.length === 0) || !rAssignBindsName(call)) return [];
  const at = call.endPosition;
  if (binding === null) {
    // A constant or `NULL` is not a function.
    return entries
      .filter(({ value }) => value.type !== 'null' && !isRConstantValue(value))
      .map(({ name }) => ({ name, at }));
  }
  const literal = binding.value.type === 'function_definition';
  if (literal && rAssignMintsDefinition(call)) {
    defined.names.add(binding.name);
    defined.assignCalls.push(positionKey(call));
    return [];
  }
  return literal || isLexicalAssignment(binding.value) ? [{ name: binding.name, at }] : [];
}

/** The bindings `node` makes that have no definition node, and the names it defines. */
function bindingsOf(
  node: SyntaxNode,
  defined: Definitions,
  aliases: ReadonlySet<string>,
): readonly Binding[] {
  if (node.type === 'call') return callBindingsOf(node, defined, aliases);
  if (node.type === 'for_statement') {
    const variable = node.childForFieldName('variable');
    return variable === null ? [] : [{ name: variable.text, at: variable.endPosition }];
  }
  if (node.type === 'function_definition') {
    const formals: Binding[] = [];
    for (const parameter of node.childForFieldName('parameters')?.namedChildren ?? []) {
      const name = parameter.type === 'parameter' ? parameter.childForFieldName('name') : null;
      if (name?.type !== 'identifier') continue;
      // R skips a constant at a call; a `NULL` default is the optional-callback idiom.
      const value = parameter.childForFieldName('default');
      if (value !== null && isRConstantValue(value)) continue;
      formals.push({ name: name.text, at: node.startPosition });
    }
    return formals;
  }
  if (node.type !== 'binary_operator') return [];
  const operator = node.childForFieldName('operator')?.text;
  const leftward = operator === '<-' || operator === '=';
  if (!leftward && operator !== '->' && operator !== '<<-') return [];
  const target = node.childForFieldName(operator === '->' ? 'rhs' : 'lhs');
  const value = node.childForFieldName(operator === '->' ? 'lhs' : 'rhs');
  if (target === null || value === null) return [];
  if (value.type === 'function_definition' && operator !== '->' && target.type === 'identifier') {
    defined.names.add(rBareName(target.text));
    return [];
  }
  // `<<-` assigns outward; a constant or `NULL` is not a function.
  if (operator === '<<-' || value.type === 'null' || isRConstantValue(value)) return [];
  // A quoted function literal has no definition node, so it is recorded here too.
  const name =
    target.type === 'identifier'
      ? rBoundName(node)
      : target.type === 'string'
        ? plainStringText(target)
        : complexTargetName(target);
  return name === null ? [] : [{ name, at: node.endPosition }];
}

/** The variable a complex target (`x$a`, `x[[i]]`, `names(x)`) writes, or null. */
function complexTargetName(target: SyntaxNode): string | null {
  const base = rAssignmentBase(target);
  return base === null || base.text === 'self' ? null : rBareName(base.text);
}

/**
 * The bindings under `root` that may hold a function and have no definition node: formals
 * without a constant default, `<-`, `=` and `->` of a value that may be a function, `for`
 * variables, and `assign`/`delayedAssign`/`list2env` calls that bind in the frame but define
 * nothing. Each carries its frame, the nearest enclosing function or block (`blockScopes`, by
 * node id). Only names that a function literal also defines somewhere in the file are kept, as
 * only those can matter to the hook. Also the positions of the `assign` calls that are
 * definitions. `frameNames` gives the names a node's frame binds from outside its own code, by
 * node id (the list of `with(list(..), expr)`), bound where the frame starts. One linear pass
 * with an explicit stack.
 */
export function rUnknownBindings(
  root: SyntaxNode,
  blockScopes: ReadonlySet<number>,
  frameNames: ReadonlyMap<number, readonly string[]> = new Map(),
): { bindings: RUnknownBinding[]; assignDefinitions: string[] } {
  const found: RUnknownBinding[] = [];
  const defined: Definitions = { names: new Set(), assignCalls: [] };
  const aliases = rEnvironmentAliases(root, blockScopes);
  const pending = [{ node: root, frame: positionKey(root), held: aliases.get(root.id) ?? NONE }];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const { node } = item;
    const opensFrame = node.type === 'function_definition' || blockScopes.has(node.id);
    const frame = opensFrame ? positionKey(node) : item.frame;
    const held = opensFrame ? (aliases.get(node.id) ?? NONE) : item.held;
    const outside = blockScopes.has(node.id)
      ? (frameNames.get(node.id) ?? []).map((name) => ({ name, at: node.startPosition }))
      : [];
    const written = rAliasWriteBindings(node, held).map(({ name }) => ({
      name,
      at: node.endPosition,
    }));
    for (const { name, at } of [...outside, ...written, ...bindingsOf(node, defined, held)]) {
      found.push({ frame, name: rBareName(name), line: at.row + 1, col: at.column });
    }
    for (const child of node.namedChildren) pending.push({ node: child, frame, held });
  }
  return {
    bindings: found.filter((binding) => defined.names.has(binding.name)),
    assignDefinitions: defined.assignCalls,
  };
}

const assignDefinitionsByFile = new Map<string, ReadonlySet<string>>();

/** Record the positions of the `assign` calls of `filePath` that are definitions. */
export function recordRAssignDefinitions(filePath: string, keys: readonly string[]): void {
  if (keys.length === 0) assignDefinitionsByFile.delete(filePath);
  else assignDefinitionsByFile.set(filePath, new Set(keys));
}

/** The recorded `assign` definitions of `filePath`, if any. */
export function rAssignDefinitionsOf(filePath: string): ReadonlySet<string> | undefined {
  return assignDefinitionsByFile.get(filePath);
}

const unknownBindingsByFile = new Map<string, ReadonlyMap<string, readonly RUnknownBinding[]>>();

const bindingKey = (frame: string, name: string): string => `${frame}:${name}`;

/** Record the unknown bindings of `filePath`, replacing an earlier parse's record. */
export function recordRUnknownBindings(
  filePath: string,
  bindings: readonly RUnknownBinding[],
): void {
  if (bindings.length === 0) {
    unknownBindingsByFile.delete(filePath);
    return;
  }
  const byKey = new Map<string, RUnknownBinding[]>();
  for (const binding of bindings) {
    const key = bindingKey(binding.frame, binding.name);
    const group = byKey.get(key);
    if (group === undefined) byKey.set(key, [binding]);
    else group.push(binding);
  }
  unknownBindingsByFile.set(filePath, byKey);
}

/** The recorded unknown bindings of `filePath`, if any. */
export function rUnknownBindingsOf(filePath: string): readonly RUnknownBinding[] | undefined {
  const byKey = unknownBindingsByFile.get(filePath);
  return byKey === undefined ? undefined : [...byKey.values()].flat();
}

const CALLABLE = new Set(['Function', 'Method', 'Constructor']);

const UNKNOWN: UnqualifiedCallResolution = { kind: 'unknown', candidateIds: [] };

type Position = { readonly startLine: number; readonly startCol: number };

const isAtOrBefore = (line: number, col: number, other: Position): boolean =>
  line < other.startLine || (line === other.startLine && col <= other.startCol);

function startsAtOrBefore(def: SymbolDefinition, start: Position): boolean {
  const range = def.declarationRange;
  return range === undefined || isAtOrBefore(range.startLine, range.startCol, start);
}

/** The latest of `items` by the start `at` gives, or `undefined` for none. */
function latest<T>(items: readonly T[], at: (item: T) => Position): T | undefined {
  let found: T | undefined;
  for (const item of items) {
    if (found === undefined || isAtOrBefore(at(found).startLine, at(found).startCol, at(item))) {
      found = item;
    }
  }
  return found;
}

const NO_POSITION: Position = { startLine: 0, startCol: 0 };

/**
 * The binding of a call outward from `frame`, the scope that holds a local the call does not
 * reach. `unknown` when this file has nothing there.
 */
function resolveOutward(
  site: ReferenceSite,
  callScope: Scope,
  frame: Scope,
  start: Position,
  scopes: ScopeResolutionIndexes,
): UnqualifiedCallResolution {
  if (frame.parent === null) return UNKNOWN;
  const outward = lookupNameClaim(frame.parent, site.name, scopes, {
    // A block evaluates in place, so the outer name is read as of where the block starts; a
    // function body runs when called, after its surroundings are set up.
    position: frame.kind === 'Function' ? undefined : frame.range,
    purpose: 'value',
    callee: true,
  });
  if (outward.status !== 'resolved') return UNKNOWN;
  const callable = new Map<string, SymbolDefinition>();
  for (const b of outward.bindings) {
    if (CALLABLE.has(b.def.type)) callable.set(b.def.nodeId, b.def);
  }
  if (callable.size === 0) return UNKNOWN;
  if (outward.scope?.kind === 'Module') {
    const byName = moduleFunctionDefsByName(outward.scope);
    const group = byName.get(site.name) ?? byName.get(`\`${site.name}\``);
    if (group !== undefined && group.length >= 2) {
      let insideFunction = false;
      for (let s: Scope | undefined = callScope; s !== undefined; ) {
        if (s.kind === 'Function') insideFunction = true;
        s = s.parent === null ? undefined : scopes.scopeTree.getScope(s.parent as ScopeId);
      }
      return { kind: 'resolved', definition: pickRepeatedModuleDef(group, start, insideFunction) };
    }
  }
  if (callable.size === 1) return { kind: 'resolved', definition: [...callable.values()][0] };
  return { kind: 'unknown', candidateIds: [...callable.keys()] };
}

/**
 * The `resolveUnqualifiedCall` hook for a free call whose name a function literal binds LATER in
 * the same frame (`helper(); helper <- function() 2`). R never reaches that literal, so the call
 * is bound to the nearest earlier binding of the frame: an earlier literal, or nothing when the
 * nearest earlier binding has no definition node, or else outward, from the scope above the one
 * that holds the later local. `undefined` (the shared lookup decides) when no local literal
 * follows the call, and for a call whose run order is unknown (`rOrderUnsafeCallKeys`) or that
 * sits in a nested function of the frame: such a call keeps the link it had before `assign` was a
 * definition, so when every local is an `assign` written after it, it is bound outward. When the outward lookup finds nothing in this file the result
 * is `unknown`: the contract cannot say "skip the local and continue to the global fallback", so
 * a cross-file outer definition gets no edge.
 */
export function resolveLocalCallBeforeDefinition(
  site: ReferenceSite,
  scopes: ScopeResolutionIndexes,
): UnqualifiedCallResolution | undefined {
  const start = site.atRange;
  if (start === undefined) return undefined;
  const callScope = scopes.scopeTree.getScope(site.inScope);
  if (callScope === undefined) return undefined;
  const claim = lookupNameClaim(site.inScope, site.name, scopes, {
    position: start,
    purpose: 'value',
    callee: true,
  });
  const frame = claim.scope;
  if (claim.status !== 'resolved' || frame === undefined || frame.kind === 'Module') {
    return undefined;
  }
  // A function nested in the frame runs later than the whole frame body.
  let nested = false;
  for (let s: Scope | undefined = callScope; s !== undefined && s.id !== frame.id; ) {
    if (s.kind === 'Function') nested = true;
    s = s.parent === null ? undefined : scopes.scopeTree.getScope(s.parent);
  }
  const locals = claim.bindings.filter((b) => b.origin === 'local' && b.def.type === 'Function');
  const frameKey = `${frame.range.startLine}:${frame.range.startCol}`;
  const unknown =
    unknownBindingsByFile
      .get(callScope.filePath)
      ?.get(bindingKey(frameKey, rBareName(site.name))) ?? [];
  if (
    nested ||
    orderUnsafeByFile.get(callScope.filePath)?.has(`${start.startLine}:${start.startCol}`)
  ) {
    const assigned = assignDefinitionsByFile.get(callScope.filePath);
    const onlyLaterAssigns =
      locals.length > 0 &&
      locals.every(
        ({ def }) =>
          !startsAtOrBefore(def, start) &&
          assigned?.has(`${def.declarationRange?.startLine}:${def.declarationRange?.startCol}`) ===
            true,
      );
    if (!onlyLaterAssigns) return undefined;
    return unknown.length > 0 ? UNKNOWN : resolveOutward(site, callScope, frame, start, scopes);
  }
  if (locals.every((b) => startsAtOrBefore(b.def, start))) return undefined;

  const unknownBefore = latest(
    unknown.filter((b) => isAtOrBefore(b.line, b.col, start)),
    (b) => ({ startLine: b.line, startCol: b.col }),
  );
  const literalBefore = latest(
    locals.filter((b) => startsAtOrBefore(b.def, start)),
    (b) => b.def.declarationRange ?? NO_POSITION,
  );
  if (unknownBefore !== undefined) {
    const at = literalBefore?.def.declarationRange ?? NO_POSITION;
    if (literalBefore === undefined || !isAtOrBefore(unknownBefore.line, unknownBefore.col, at)) {
      return UNKNOWN;
    }
  }
  if (literalBefore !== undefined) return { kind: 'resolved', definition: literalBefore.def };
  return resolveOutward(site, callScope, frame, start, scopes);
}
