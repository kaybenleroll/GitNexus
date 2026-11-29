/**
 * R: export status follows the owner of a definition (r-export-owner).
 *
 * A top-level definition of a package's `R/` files is matched against that package's NAMESPACE.
 * A class member follows its own visibility (public exported, private not), and a function
 * defined inside another function is never exported; neither is decided by a NAMESPACE entry
 * that happens to share its bare name. The flag feeds entry-point scoring, whose export bonus
 * is pinned at the end.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import { SupportedLanguages } from 'gitnexus-shared';
import { calculateEntryPointScore } from '../../../src/core/ingestion/entry-point-scoring.js';
import { FIXTURES, runPipelineFromRepo, type PipelineResult } from './helpers.js';

beforeAll(() => vi.stubEnv('GITNEXUS_WORKER_READY_TIMEOUT_MS', '60000'));
afterAll(() => vi.unstubAllEnvs());

let result: PipelineResult;
beforeAll(async () => {
  result = await runPipelineFromRepo(path.join(FIXTURES, 'r-export-owner'), () => {});
}, 60000);

interface Def {
  label: string;
  id: string;
  line: number;
  isExported: unknown;
}

/** Definitions of `name` in `file`, by line, so two same-named nodes stay distinguishable. */
const defs = (name: string, file: string): Def[] => {
  const out: Def[] = [];
  result.graph.forEachNode((n) => {
    if (n.properties.name !== name || n.properties.language !== SupportedLanguages.R) return;
    if (!String(n.properties.filePath).endsWith(file)) return;
    if (n.label === 'File' || n.label === 'Folder') return;
    out.push({
      label: n.label,
      id: n.id,
      line: n.properties.startLine as number,
      isExported: n.properties.isExported,
    });
  });
  return out.sort((a, b) => a.line - b.line);
};

const exportedOf = (label: string, name: string, file: string): unknown[] =>
  defs(name, file)
    .filter((d) => d.label === label)
    .map((d) => d.isExported);

const PKG = 'R/owners.R';
const SCRIPT = 'scripts/standalone.R';

describe('R: export status of top-level definitions in a package', () => {
  it('matches top-level definitions against NAMESPACE', () => {
    expect(exportedOf('Function', 'top', PKG)[0]).toBe(true);
    expect(exportedOf('Function', 'outer', PKG)).toEqual([true]);
    expect(exportedOf('Function', 'priv_top', PKG)).toEqual([false]);
    expect(exportedOf('Class', 'Counter', PKG)).toEqual([true]);
  });

  it('still matches a class the NAMESPACE does not export by name', () => {
    expect(exportedOf('Class', 'Stack', PKG)).toEqual([false]);
    expect(exportedOf('Class', 'Shape', PKG)).toEqual([false]);
  });
});

describe('R: nested functions are not exported', () => {
  it('reads false for a nested function whose name is not exported', () => {
    expect(exportedOf('Function', 'inner', PKG)).toEqual([false]);
  });

  it('reads false for a nested function sharing its name with an export', () => {
    // `top` is defined twice: the exported top-level one (line 2) and a local one inside `outer`.
    const tops = defs('top', PKG).filter((d) => d.label === 'Function');
    expect(tops.map((d) => d.isExported)).toEqual([true, false]);
  });

  it('does not treat a definition in a top-level block as nested', () => {
    expect(exportedOf('Function', 'block_scoped', PKG)).toEqual([true]);
  });

  it('applies outside a package too', () => {
    expect(exportedOf('Function', 'run_all', SCRIPT)).toEqual([true]);
    expect(exportedOf('Function', 'step', SCRIPT)).toEqual([false]);
  });

  it('leaves no transient marker on any node', () => {
    const marked: string[] = [];
    result.graph.forEachNode((n) => {
      if ('rNestedFunction' in n.properties) marked.push(n.id);
    });
    expect(marked).toEqual([]);
  });
});

describe('R: class members follow their own visibility', () => {
  it('exports a public R6 method that the NAMESPACE does not list', () => {
    expect(exportedOf('Method', 'run', PKG)).toEqual([true]);
  });

  it('does not let a NAMESPACE export of the same name decide a member', () => {
    // The public member `top` shares its name with `export(top)`: true by its own visibility;
    // a private member of that name would read false (see the script fixture's `hidden`).
    expect(exportedOf('Method', 'top', PKG)).toEqual([true]);
  });

  it('does not export a private R6 method', () => {
    expect(exportedOf('Method', 'secret', PKG)).toEqual([false]);
  });

  it('applies outside a package too', () => {
    expect(exportedOf('Method', 'go', SCRIPT)).toEqual([true]);
    expect(exportedOf('Method', 'hidden', SCRIPT)).toEqual([false]);
  });

  it('keeps NAMESPACE matching for an S4 method, which carries no visibility', () => {
    expect(exportedOf('Method', 'area', PKG)).toEqual([false]);
  });

  it('keeps NAMESPACE matching for an S4 method the NAMESPACE lists', () => {
    expect(exportedOf('Method', 'perimeter', PKG)).toEqual([true]);
  });

  it('reads a public S4 slot as exported even when its class is not exported', () => {
    // `Shape` is not in the NAMESPACE (see above), yet its slot `side` is a public member.
    expect(exportedOf('Class', 'Shape', PKG)).toEqual([false]);
    expect(exportedOf('Property', 'side', PKG)).toEqual([true]);
  });

  it('exports public RefClass members', () => {
    expect(exportedOf('Method', 'push', PKG)).toEqual([true]);
    expect(exportedOf('Property', 'items', PKG)).toEqual([true]);
  });
});

describe('R: the export flag feeds the entry-point score', () => {
  // `calculateEntryPointScore` doubles the score of an exported symbol (entry-point-scoring.ts),
  // and process detection passes it the node's `isExported`. The same name and call counts are
  // scored with the flag each member of one class really carries, so only the flag differs.
  const score = (name: string) => {
    const [def] = defs(name, PKG).filter((d) => d.label === 'Method');
    return calculateEntryPointScore('member', SupportedLanguages.R, def.isExported === true, 1, 3);
  };

  it('scores a public member at twice a private one with the same call counts', () => {
    const pub = score('run');
    const priv = score('secret');
    expect(pub.reasons).toContain('exported');
    expect(priv.reasons).not.toContain('exported');
    expect(pub.score).toBe(priv.score * 2);
  });

  it('scores a public member that no NAMESPACE entry lists above a nested helper', () => {
    const [helper] = defs('inner', PKG);
    const nested = calculateEntryPointScore(
      'member',
      SupportedLanguages.R,
      helper.isExported === true,
      1,
      3,
    );
    expect(score('run').score).toBe(nested.score * 2);
  });
});
