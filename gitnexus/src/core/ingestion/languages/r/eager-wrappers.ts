/**
 * Calls that evaluate some of their arguments in place, in the caller's frame, where they are
 * written. A binding made there is made in the frame (`force(assign("h", f))`), and a call there
 * runs in written order. One table serves both questions, so the two cannot disagree.
 *
 * Each row was checked by running it (R 4.6.1, testthat 3.3.2, withr 3.0.3), formals included.
 * `withr::with_tempfile` and `with_connection` are absent because they evaluate their code in an
 * environment of its own; so is every `with_*` that was not run. A user function with a row's name
 * that does not evaluate its argument is not detected.
 */
import type { SyntaxNode } from '../../utils/ast-helpers.js';

export interface REagerWrapper {
  /** The package the callee may be qualified with. */
  readonly namespace: 'base' | 'testthat' | 'withr';
  /** The callee's formals, in order, as far as R's argument matching needs them. */
  readonly formals: readonly string[];
  /** The formals whose argument is evaluated in the caller's frame. */
  readonly evaluated: readonly string[];
}

const row = (
  namespace: REagerWrapper['namespace'],
  formals: readonly string[],
  evaluated: readonly string[],
): REagerWrapper => ({ namespace, formals, evaluated });

const baseX = row('base', ['x'], ['x']);
const suppress = row('base', ['expr', 'classes'], ['expr']);
const expectation = row('testthat', ['object', '...'], ['object']);
const withNew = row('withr', ['new', 'code', '...'], ['code']);

const WRAPPERS: ReadonlyMap<string, REagerWrapper> = new Map([
  ['force', baseX],
  ['invisible', baseX],
  ['identity', baseX],
  ['system.time', row('base', ['expr', 'gcFirst'], ['expr'])],
  ['suppressWarnings', suppress],
  ['suppressMessages', suppress],
  ['try', row('base', ['expr', 'silent', 'outFile'], ['expr'])],
  ['tryCatch', row('base', ['expr', '...', 'finally'], ['expr', 'finally'])],
  ['expect_error', expectation],
  ['expect_warning', expectation],
  ['expect_message', expectation],
  ['expect_no_error', expectation],
  ['expect_output', expectation],
  ['expect_silent', expectation],
  ['with_options', withNew],
  ['with_envvar', withNew],
  ['with_dir', withNew],
  ['with_seed', row('withr', ['seed', 'code', '...'], ['code'])],
  ['with_locale', withNew],
  ['with_collate', withNew],
  ['with_language', row('withr', ['lang', 'code'], ['code'])],
  ['with_libpaths', withNew],
  ['with_path', withNew],
  ['with_par', withNew],
  ['with_pdf', withNew],
  ['with_message_sink', withNew],
  ['with_output_sink', withNew],
  ['with_rng_version', row('withr', ['version', 'code'], ['code'])],
  ['with_timezone', row('withr', ['tz', 'code'], ['code'])],
  ['with_namespace', row('withr', ['package', 'code', '...'], ['code'])],
  ['with_environment', row('withr', ['env', 'code', '...'], ['code'])],
  ['with_package', row('withr', ['package', 'code', '...'], ['code'])],
  ['with_file', row('withr', ['file', 'code'], ['code'])],
  ['with_tempdir', row('withr', ['code', 'clean', '...'], ['code'])],
]);

/** The bare callee name of `call` when it is written bare or as `<namespace>::name`. */
export function rCalleeIn(call: SyntaxNode, ...namespaces: readonly string[]): string | undefined {
  let callee = call.childForFieldName('function');
  if (callee?.type === 'namespace_operator') {
    const qualifier = callee.childForFieldName('lhs')?.text;
    if (qualifier === undefined || !namespaces.includes(qualifier)) return undefined;
    callee = callee.childForFieldName('rhs');
  }
  // `return` is a node type of its own in the grammar, not an identifier.
  return callee?.type === 'identifier' || callee?.type === 'return' ? callee.text : undefined;
}

/** The table row of `call`, when it is one of the listed callees, bare or in its package. */
export function rEagerWrapperOf(call: SyntaxNode): REagerWrapper | undefined {
  const name = rCalleeIn(call, 'base', 'testthat', 'withr');
  const wrapper = name === undefined ? undefined : WRAPPERS.get(name);
  if (wrapper === undefined) return undefined;
  const callee = call.childForFieldName('function');
  if (callee?.type !== 'namespace_operator') return wrapper;
  return callee.childForFieldName('lhs')?.text === wrapper.namespace ? wrapper : undefined;
}
