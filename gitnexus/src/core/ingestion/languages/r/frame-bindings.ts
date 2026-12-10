/**
 * Bindings of a name in the current frame that only the call-before-local rule reads
 * (`local-order.ts`). They get no definition node and no lexical name, so they affect only a call
 * written before a later local function of the same name.
 */
import type { SyntaxNode } from '../../utils/ast-helpers.js';
import { rCalleeIn } from './eager-wrappers.js';
import {
  ASSIGN_FORMALS,
  DELAYED_ASSIGN_FORMALS,
  LIST2ENV_FORMALS,
  getRMatchedArgument,
  isRLiteralFalse,
  plainStringText,
  rList2EnvEntries,
} from './naming-argument.js';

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

/** The value of the argument R matches to `formal`; undefined when no argument reaches it. */
type Matched = (formal: string) => SyntaxNode | null | undefined;

const matchedIn =
  (list: SyntaxNode, formals: readonly string[]): Matched =>
  (formal) => {
    const argument = getRMatchedArgument(list, formals, formal);
    return argument === null ? undefined : argument.childForFieldName('value');
  };

/** Whether an `assign` call with these arguments writes the frame it runs in. */
function assignsHere(matched: Matched): boolean {
  const envir = matched('envir');
  // `envir` wins over `pos`.
  if (envir !== undefined) return isFrameEnvironment(envir);
  const pos = matched('pos');
  return pos === undefined || isFrameEnvironment(pos) || isMinusOne(pos);
}

const bindingOf = (
  nameNode: SyntaxNode | null | undefined,
  value: SyntaxNode | null | undefined,
): readonly RFrameBinding[] => {
  const name = nameNode ? plainStringText(nameNode) : null;
  return name === null || !value ? [] : [{ name, value }];
};

function assignBindings(matched: Matched): readonly RFrameBinding[] {
  const inherits = matched('inherits');
  if (inherits && !isRLiteralFalse(inherits)) return [];
  return assignsHere(matched) ? bindingOf(matched('x'), matched('value')) : [];
}

/**
 * What a call binds in the frame it runs in beyond what `rAssignCallBinding` and
 * `rList2EnvBindings` read: `assign` with `envir`, `pos` or `base::`, `delayedAssign` with
 * `assign.env` or `base::`, `base::list2env` and `makeActiveBinding`.
 */
export function rUnmodelledBindings(call: SyntaxNode): readonly RFrameBinding[] {
  if (call.type !== 'call') return [];
  const name = rCalleeIn(call, 'base');
  const list = call.childForFieldName('arguments');
  if (name === undefined || list === null) return [];
  const qualified = call.childForFieldName('function')?.type === 'namespace_operator';
  switch (name) {
    case 'assign':
      return assignBindings(matchedIn(list, ASSIGN_FORMALS));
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
