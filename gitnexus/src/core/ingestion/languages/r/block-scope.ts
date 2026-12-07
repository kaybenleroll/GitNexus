import type Parser from 'tree-sitter';

/**
 * Calls whose braced argument R evaluates in an environment of its own. The `@scope.block`
 * patterns of query.ts repeat this list inside their tree-sitter predicates (a query string
 * cannot interpolate it); a unit test keeps the two in step.
 */
export const R_BLOCK_SCOPE_CALLS: readonly string[] = [
  'local',
  'test_that',
  'describe',
  'it',
  'with',
  'within',
];

const BLOCK_SCOPE_CALL_NAMES: ReadonlySet<string> = new Set(R_BLOCK_SCOPE_CALLS);

/** Whether `node` is the braces of a block scope: `local({...})`, `test_that(desc, {...})`, ... */
export function isBlockScopeBody(node: Parser.SyntaxNode): boolean {
  return blockScopeCallName(node) !== undefined;
}

/**
 * The bare name of the block-scope call whose braced argument `node` is (`testthat::test_that`
 * gives `test_that`), or undefined when `node` is not the braces of a block scope.
 */
export function blockScopeCallName(node: Parser.SyntaxNode): string | undefined {
  if (node.type !== 'braced_expression' || node.parent?.type !== 'argument') return undefined;
  if (node.parent.childForFieldName('value')?.id !== node.id) return undefined;
  const call = node.parent.parent?.parent;
  if (call?.type !== 'call') return undefined;
  let callee = call.childForFieldName('function');
  if (callee?.type === 'namespace_operator') callee = callee.childForFieldName('rhs');
  if (callee?.type !== 'identifier') return undefined;
  return BLOCK_SCOPE_CALL_NAMES.has(callee.text) ? callee.text : undefined;
}

/**
 * The `isLocalScopeBody` provider hook: the bare call name when `node` is the braces of a block
 * scope. Definitions inside take it as their id prefix (`test_that.f@6:2`), so same-named
 * definitions of sibling blocks stay distinct nodes.
 */
export function rLocalScopeBody(node: Parser.SyntaxNode): string | undefined {
  return blockScopeCallName(node);
}
