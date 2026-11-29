/**
 * R owner hooks for the shared ingestion pipeline.
 *
 * R has no class syntax: R6 / RefClass members belong to a call or assignment
 * (`Foo <- R6::R6Class(...)`, `setRefClass(...)`), not to an enclosing
 * container node. `resolveMemberOwnerNode` hands the member extractors that
 * owner node. Members whose owner is a string (`setMethod("area", "Circle",
 * ...)`) or a top-level R6/RefClass call are instead tied to their class after
 * all chunks merge: `definitionPropertiesExtractor` records the owner name as
 * an `ownerNameHint`, resolved by R's `postParse` hook. The same extractor flags a named
 * function defined inside another function (`rNestedFunction`), which `postParse` reads to
 * keep it out of the exported set.
 */

import type { SyntaxNode } from '../../utils/ast-helpers.js';
import type { DefinitionPropertiesContext } from '../../language-provider.js';
import {
  findRFieldOwnerNode,
  getRClassNameOfOwnerNode,
  getRTopLevelPropertyOwnerName,
} from '../../field-extractors/r.js';
import { getRTopLevelMethodOwnerName } from '../../method-extractors/r.js';

/**
 * Transient marker on a `Function` node defined inside another function body. It is not part of
 * the graph schema: R's `postParse` hook reads it to tag the node as not exported, then drops it.
 */
export const R_NESTED_FUNCTION_PROPERTY = 'rNestedFunction';

/** Whether any ancestor of `definitionNode` is a function body (it is a local, not a top-level). */
const isInsideRFunction = (definitionNode: SyntaxNode): boolean => {
  for (let ancestor = definitionNode.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.type === 'function_definition') return true;
  }
  return false;
};

/** `LanguageProvider.resolveMemberOwnerNode` for R. */
export const rResolveMemberOwnerNode = (definitionNode: SyntaxNode): SyntaxNode | null =>
  findRFieldOwnerNode(definitionNode);

/**
 * `LanguageProvider.resolveDetachedOwnerName` for R: the class name an ancestor
 * call or assignment declares (`Foo <- R6Class(...)`, `setClass("Foo", ...)`,
 * `setRefClass("Foo", ...)`) or the class a `setMethod("m", "Foo", ...)` call
 * names in its signature. It qualifies the member's id (`Method:<file>:Foo.m`,
 * `Property:<file>:Foo.x`), so two classes in one file that share a member name
 * stay distinct nodes. It carries no graph id: the owner edge is still attached
 * by `postParse` through `ownerNameHint`.
 */
export const rResolveDetachedOwnerName = (ancestor: SyntaxNode): string | undefined =>
  getRClassNameOfOwnerNode(ancestor) ?? getRTopLevelMethodOwnerName(ancestor) ?? undefined;

/**
 * `LanguageProvider.definitionPropertiesExtractor` for R: the deferred owner
 * name (`ownerNameHint`) of a `Method`/`Property` whose owning class is named by
 * a string argument or a top-level R6/RefClass call rather than a syntactic
 * ancestor, and the nested-function marker of a `Function` defined inside another function.
 */
export const rDefinitionProperties = (
  ctx: DefinitionPropertiesContext,
): Readonly<Record<string, unknown>> | undefined => {
  if (ctx.nodeLabel === 'Function') {
    return isInsideRFunction(ctx.definitionNode)
      ? { [R_NESTED_FUNCTION_PROPERTY]: true }
      : undefined;
  }
  const ownerNameHint =
    ctx.nodeLabel === 'Method'
      ? (getRTopLevelMethodOwnerName(ctx.definitionNode) ??
        getRTopLevelPropertyOwnerName(ctx.definitionNode))
      : ctx.nodeLabel === 'Property'
        ? getRTopLevelPropertyOwnerName(ctx.definitionNode)
        : null;
  return ownerNameHint ? { ownerNameHint } : undefined;
};
