/**
 * Bindings of a name in the current frame that only the call-before-local rule reads
 * (`local-order.ts`). They get no definition node and no lexical name, so they affect only a call
 * written before a later local function of the same name.
 */
import type { SyntaxNode } from '../../utils/ast-helpers.js';
import { isRConstantValue } from './assignment.js';
import { rBareName } from './bare-name.js';
import { rCalleeIn } from './eager-wrappers.js';
import {
  ASSIGN_FORMALS,
  DELAYED_ASSIGN_FORMALS,
  LIST2ENV_FORMALS,
  getRMatchedArgument,
  isCurrentEnvironment,
  plainStringText,
  rArgumentName,
  rList2EnvEntries,
  rPipedInput,
} from './naming-argument.js';

/** `do.call`'s formals, in order (base package). */
const DO_CALL_FORMALS: readonly string[] = ['what', 'args', 'quote', 'envir'];
/** `makeActiveBinding`'s formals, in order (base package). */
const ACTIVE_BINDING_FORMALS: readonly string[] = ['sym', 'fun', 'env'];

/** A name a call binds in its own frame, with the value it gives it. */
export interface RFrameBinding {
  readonly name: string;
  readonly value: SyntaxNode;
}

/** Whether `node` is `environment()` or `base::environment()`: the current frame. */
function isFrameEnvironment(node: SyntaxNode | null): boolean {
  if (node?.type !== 'call' || rCalleeIn(node, 'base') !== 'environment') return false;
  const args = node.childForFieldName('arguments');
  return args === null || !args.namedChildren.some((child) => child.type === 'argument');
}

/** Whether `node` is `-1`, the default `pos` of `assign`: the current frame. */
function isMinusOne(node: SyntaxNode | null): boolean {
  if (node?.type !== 'unary_operator' || node.childForFieldName('operator')?.text !== '-') {
    return false;
  }
  const operand = node.childForFieldName('rhs')?.text;
  return operand === '1' || operand === '1L';
}

/** The text of a raw string, `r"(..)"` and its other delimiters, else null. */
function rawStringText(node: SyntaxNode): string | null {
  if (node.type !== 'string') return null;
  const match = /^[rR](["'])(-*)(?:\((.*)\)|\[(.*)\]|\{(.*)\})\2\1$/s.exec(node.text);
  return (match?.[3] ?? match?.[4] ?? match?.[5]) || null;
}

/**
 * The name a string binds: a plain or raw string. One that contains a backtick is another name
 * than the backticked call name, so it binds nothing the rule reads.
 */
export function rQuotedName(node: SyntaxNode): string | null {
  const name = plainStringText(node) ?? rawStringText(node);
  return name === null || name.includes('`') ? null : name;
}

/** Whether `node` is `sys.frame(sys.nframe())`: the current frame. */
function isOwnSysFrame(node: SyntaxNode): boolean {
  if (node.type !== 'call' || rCalleeIn(node, 'base') !== 'sys.frame') return false;
  const args =
    node
      .childForFieldName('arguments')
      ?.namedChildren.filter((child) => child.type === 'argument') ?? [];
  const which = args.length === 1 ? args[0].childForFieldName('value') : null;
  return (
    which?.type === 'call' &&
    rCalleeIn(which, 'base') === 'sys.nframe' &&
    !which.childForFieldName('arguments')?.namedChildren.some((child) => child.type === 'argument')
  );
}

/** The value of the argument R matches to `formal`; undefined when no argument reaches it. */
type Matched = (formal: string) => SyntaxNode | null | undefined;

const matchedIn =
  (list: SyntaxNode, formals: readonly string[]): Matched =>
  (formal) => {
    const argument = getRMatchedArgument(list, formals, formal);
    return argument === null ? undefined : argument.childForFieldName('value');
  };

/**
 * Whether an `assign` call with these arguments writes the frame it runs in. `aliases` are the
 * frame's variables that hold its own environment (`rEnvironmentAliases`).
 */
function assignsHere(matched: Matched, aliases: ReadonlySet<string>): boolean {
  const isHere = (target: SyntaxNode | null): boolean =>
    isFrameEnvironment(target) ||
    (target?.type === 'identifier' && aliases.has(rBareName(target.text)));
  const envir = matched('envir');
  // `envir` wins over `pos`.
  if (envir !== undefined) return isHere(envir) || (envir !== null && isOwnSysFrame(envir));
  const pos = matched('pos');
  return pos === undefined || isHere(pos) || isMinusOne(pos);
}

const bindingOf = (
  nameNode: SyntaxNode | null | undefined,
  value: SyntaxNode | null | undefined,
): readonly RFrameBinding[] => {
  const name = nameNode ? rQuotedName(nameNode) : null;
  return name === null || !value ? [] : [{ name, value }];
};

function assignBindings(matched: Matched, aliases: ReadonlySet<string>): readonly RFrameBinding[] {
  // `inherits = TRUE` still writes this frame or an enclosing one the name is then read from.
  return assignsHere(matched, aliases) ? bindingOf(matched('x'), matched('value')) : [];
}

/**
 * The arguments of `input |> assign(..)`: the named ones take their formals and `input` and then
 * the unnamed ones fill the rest in order. An argument name that spells no formal exactly gives up.
 */
function matchedPiped(list: SyntaxNode, input: SyntaxNode): Matched | null {
  const bound = new Map<string, SyntaxNode | null>();
  const unnamed: (SyntaxNode | null)[] = [input];
  for (const argument of list.namedChildren) {
    if (argument.type !== 'argument') continue;
    const name = argument.childForFieldName('name');
    const value = argument.childForFieldName('value');
    if (name === null) unnamed.push(value);
    else if (!ASSIGN_FORMALS.includes(rArgumentName(name))) return null;
    else bound.set(rArgumentName(name), value);
  }
  let next = 0;
  for (const formal of ASSIGN_FORMALS) {
    if (bound.has(formal) || next >= unnamed.length) continue;
    bound.set(formal, unnamed[next++]);
  }
  return (formal) => bound.get(formal);
}

/**
 * The `assign` arguments of `do.call("assign", list(..))` with no `envir` of its own, else null.
 */
function doCallAssign(list: SyntaxNode): Matched | null {
  const matched = matchedIn(list, DO_CALL_FORMALS);
  const what = matched('what');
  const args = matched('args');
  if (!what || matched('envir') !== undefined) return null;
  const isAssign =
    what.type === 'identifier' ? what.text === 'assign' : plainStringText(what) === 'assign';
  if (!isAssign || args?.type !== 'call' || rCalleeIn(args, 'base') !== 'list') return null;
  const inner = args.childForFieldName('arguments');
  return inner === null ? null : matchedIn(inner, ASSIGN_FORMALS);
}

/**
 * What a call binds in the frame it runs in beyond what `rAssignCallBinding` and
 * `rList2EnvBindings` read: `assign` with `envir`, `pos` or `base::`, `delayedAssign` with
 * `assign.env` or `base::`, `base::list2env`, `makeActiveBinding`, `do.call("assign", ..)` and
 * `v |> assign(..)`.
 */
export function rUnmodelledBindings(
  call: SyntaxNode,
  aliases: ReadonlySet<string>,
): readonly RFrameBinding[] {
  if (call.type !== 'call') return [];
  const name = rCalleeIn(call, 'base');
  const list = call.childForFieldName('arguments');
  if (name === undefined || list === null) return [];
  const qualified = call.childForFieldName('function')?.type === 'namespace_operator';
  const input = rPipedInput(call);
  if (input !== null) {
    const matched = name === 'assign' ? matchedPiped(list, input) : null;
    return matched === null ? [] : assignBindings(matched, aliases);
  }
  switch (name) {
    case 'do.call': {
      const matched = doCallAssign(list);
      return matched === null ? [] : assignBindings(matched, aliases);
    }
    case 'assign':
      return assignBindings(matchedIn(list, ASSIGN_FORMALS), aliases);
    case 'delayedAssign': {
      const matched = matchedIn(list, DELAYED_ASSIGN_FORMALS);
      const target = matched('assign.env');
      // A bare one with no `assign.env` is read by `rAssignCallBinding`.
      if (target === undefined ? !qualified : !isFrameEnvironment(target)) return [];
      return bindingOf(matched('x'), matched('value'));
    }
    case 'list2env': {
      const matched = matchedIn(list, LIST2ENV_FORMALS);
      // A bare one is read by `rList2EnvBindings`.
      if (!qualified || !isFrameEnvironment(matched('envir') ?? null)) return [];
      return rList2EnvEntries(matched('x') ?? null);
    }
    case 'makeActiveBinding': {
      const matched = matchedIn(list, ACTIVE_BINDING_FORMALS);
      if (!isFrameEnvironment(matched('env') ?? null)) return [];
      return bindingOf(matched('sym'), matched('fun'));
    }
    default:
      return [];
  }
}

/**
 * What a piped `assign`, `do.call("assign", ..)` or `list2env` rebinds as a variable of the frame
 * it is written in: a write into the current frame, or one through the variable itself
 * (`list2env(list(e = x), e)`). A write of the name into another environment is not one. Plain
 * `assign` and `delayedAssign` are read by `variableBinding`.
 */
function rebindingsOf(call: SyntaxNode): readonly RFrameBinding[] {
  if (call.type !== 'call') return [];
  const callee = rCalleeIn(call, 'base');
  const list = call.childForFieldName('arguments');
  if (callee === undefined || list === null) return [];
  if (callee === 'list2env') {
    const matched = matchedIn(list, LIST2ENV_FORMALS);
    const target = matched('envir') ?? null;
    return rList2EnvEntries(matched('x') ?? null).filter(
      ({ name }) =>
        isFrameEnvironment(target) ||
        (target?.type === 'identifier' && rBareName(target.text) === name),
    );
  }
  let matched: Matched | null = null;
  const input = rPipedInput(call);
  if (callee === 'do.call') matched = doCallAssign(list);
  else if (callee === 'assign' && input !== null) matched = matchedPiped(list, input);
  if (matched === null) return [];
  const nameNode = matched('x');
  const name = nameNode ? rQuotedName(nameNode) : null;
  return name === null ? [] : assignBindings(matched, new Set([name]));
}

/** The name a target or argument spells: an identifier, or a string with plain content. */
function spelledName(node: SyntaxNode | null | undefined): string | null {
  if (node?.type === 'identifier') return rBareName(node.text);
  return node ? rQuotedName(node) : null;
}

/** The two sides of `target <- value`, `=`, `<<-`, `->` and `->>`; null for any other node. */
function assignmentSides(
  node: SyntaxNode,
): { operator: string; target: SyntaxNode; value: SyntaxNode } | null {
  if (node.type !== 'binary_operator') return null;
  const operator = node.childForFieldName('operator')?.text ?? '';
  const rightward = operator === '->' || operator === '->>';
  if (!rightward && operator !== '<-' && operator !== '=' && operator !== '<<-') return null;
  const target = node.childForFieldName(rightward ? 'rhs' : 'lhs');
  const value = node.childForFieldName(rightward ? 'lhs' : 'rhs');
  return target === null || value === null ? null : { operator, target, value };
}

/** The name and value an assignment, `assign` or `delayedAssign` gives a variable, else null. */
function variableBinding(
  node: SyntaxNode,
): { name: string; value: SyntaxNode | null; outward: boolean } | null {
  const sides = assignmentSides(node);
  if (sides !== null) {
    const name = spelledName(sides.target);
    const outward = sides.operator === '<<-' || sides.operator === '->>';
    return name === null ? null : { name, value: sides.value, outward };
  }
  if (node.type !== 'call') return null;
  const callee = rCalleeIn(node, 'base');
  const list = node.childForFieldName('arguments');
  if (list === null || (callee !== 'assign' && callee !== 'delayedAssign')) return null;
  const matched = matchedIn(list, callee === 'assign' ? ASSIGN_FORMALS : DELAYED_ASSIGN_FORMALS);
  const nameNode = matched('x');
  const name = nameNode ? rQuotedName(nameNode) : null;
  return name === null ? null : { name, value: matched('value') ?? null, outward: false };
}

/**
 * Per frame (node id of a function or block), the variables that stand for that frame's own
 * environment: the frame binds the name, every binding of it there is a bare `environment()`
 * (`rebindingsOf` included), and it is neither a formal nor a `for` variable. A name that `<<-` or `->>` gives anything else,
 * anywhere in the file, is left out. Writes through the variable (`v$x <- 1`) are not bindings of
 * it. One linear pass with an explicit stack.
 */
export function rEnvironmentAliases(
  root: SyntaxNode,
  blockScopes: ReadonlySet<number>,
): ReadonlyMap<number, ReadonlySet<string>> {
  // Per frame, per name: whether every binding seen so far is `environment()`.
  const frames = new Map<number, Map<string, boolean>>();
  const rebound = new Set<string>();
  const record = (frame: number, name: string, isEnvironment: boolean): void => {
    let names = frames.get(frame);
    if (names === undefined) frames.set(frame, (names = new Map()));
    names.set(name, isEnvironment && names.get(name) !== false);
  };
  const pending = [{ node: root, frame: root.id }];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const { node } = item;
    const frame =
      node.type === 'function_definition' || blockScopes.has(node.id) ? node.id : item.frame;
    if (node.type === 'function_definition') {
      for (const parameter of node.childForFieldName('parameters')?.namedChildren ?? []) {
        const name = spelledName(parameter.childForFieldName('name'));
        if (name !== null) record(frame, name, false);
      }
    } else if (node.type === 'for_statement') {
      const name = spelledName(node.childForFieldName('variable'));
      if (name !== null) record(frame, name, false);
    } else {
      const binding = variableBinding(node);
      if (binding !== null) {
        const isEnvironment = isCurrentEnvironment(binding.value);
        if (!binding.outward) record(frame, binding.name, isEnvironment);
        else if (!isEnvironment) rebound.add(binding.name);
      }
      // These only stop a variable being followed; they never make one stand for the frame.
      for (const { name, value } of rebindingsOf(node)) {
        if (!isCurrentEnvironment(value)) record(frame, name, false);
      }
    }
    for (const child of node.namedChildren) pending.push({ node: child, frame });
  }
  const aliases = new Map<number, ReadonlySet<string>>();
  for (const [frame, names] of frames) {
    const held = [...names].filter(([name, only]) => only && !rebound.has(name));
    if (held.length > 0) aliases.set(frame, new Set(held.map(([name]) => name)));
  }
  return aliases;
}

/** `$name`, `$"name"` or `[["name"]]` on one of `aliases`: the name written, else null. */
function aliasMemberName(target: SyntaxNode, aliases: ReadonlySet<string>): string | null {
  let base: SyntaxNode | null;
  let member: SyntaxNode | null | undefined;
  if (target.type === 'extract_operator') {
    if (target.childForFieldName('operator')?.text !== '$') return null;
    base = target.childForFieldName('lhs');
    member = target.childForFieldName('rhs');
  } else if (target.type === 'subset2') {
    base = target.childForFieldName('function');
    const args =
      target
        .childForFieldName('arguments')
        ?.namedChildren.filter((child) => child.type === 'argument') ?? [];
    const index = args.length === 1 ? args[0].childForFieldName('value') : null;
    // `e[[x]]` names whatever `x` holds.
    member = index?.type === 'string' ? index : null;
  } else {
    return null;
  }
  if (base?.type !== 'identifier' || !aliases.has(rBareName(base.text))) return null;
  return spelledName(member);
}

/**
 * What `e$name <- value` or `e[["name"]] <- value` binds when `e` stands for the frame it is
 * written in. A constant or `NULL` is not a function.
 */
export function rAliasWriteBindings(
  node: SyntaxNode,
  aliases: ReadonlySet<string>,
): readonly RFrameBinding[] {
  if (aliases.size === 0) return [];
  const sides = assignmentSides(node);
  if (sides === null || sides.operator === '<<-' || sides.operator === '->>') return [];
  const { target, value } = sides;
  if (value.type === 'null' || isRConstantValue(value)) return [];
  const name = aliasMemberName(target, aliases);
  return name === null ? [] : [{ name, value }];
}
