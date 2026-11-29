import { describe, it, expect } from 'vitest';
import { createKnowledgeGraph } from '../../src/core/graph/graph.js';
import { refineRExportStatus } from '../../src/core/ingestion/languages/r/post-parse.js';
import type { RNamespaceInfo } from '../../src/core/ingestion/languages/r/package-config.js';
import type { NodeLabel } from 'gitnexus-shared';
import { SupportedLanguages } from 'gitnexus-shared';

// Class members follow their own visibility and nested functions are never exported, in or out
// of a package, whatever the NAMESPACE says about the bare name.
const info = (over: Partial<RNamespaceInfo> = {}): RNamespaceInfo => ({
  hasNamespaceFile: true,
  namedExports: new Set(),
  exportPatterns: [],
  importFrom: [],
  ...over,
});

interface Def {
  id: string;
  label: NodeLabel;
  name: string;
  filePath: string;
  extra?: Record<string, unknown>;
}

const DEFS: Def[] = [
  { id: 'top', label: 'Function', name: 'f', filePath: 'R/a.R' },
  {
    id: 'nested',
    label: 'Function',
    name: 'f',
    filePath: 'R/a.R',
    extra: { rNestedFunction: true },
  },
  { id: 'pub', label: 'Method', name: 'f', filePath: 'R/a.R', extra: { visibility: 'public' } },
  { id: 'priv', label: 'Method', name: 'f', filePath: 'R/a.R', extra: { visibility: 'private' } },
  { id: 'field', label: 'Property', name: 'f', filePath: 'R/a.R', extra: { visibility: 'public' } },
  { id: 's4', label: 'Method', name: 'f', filePath: 'R/a.R' },
];

const run = (config: Parameters<typeof refineRExportStatus>[1]) => {
  const graph = createKnowledgeGraph();
  for (const d of DEFS) {
    graph.addNode({
      id: d.id,
      label: d.label,
      properties: {
        name: d.name,
        filePath: d.filePath,
        language: SupportedLanguages.R,
        isExported: true,
        ...d.extra,
      },
    });
  }
  refineRExportStatus(graph, config);
  const out = new Map<string, unknown>();
  const marked: string[] = [];
  graph.forEachNode((n) => {
    out.set(n.id, n.properties.isExported);
    if ('rNestedFunction' in n.properties) marked.push(n.id);
  });
  return { out, marked };
};

describe('refineRExportStatus: members and nested functions', () => {
  it('applies the member and nested rules with no package configuration at all', () => {
    const { out, marked } = run(null);
    expect(out.get('top')).toBe(true);
    expect(out.get('nested')).toBe(false);
    expect(out.get('pub')).toBe(true);
    expect(out.get('priv')).toBe(false);
    expect(out.get('field')).toBe(true);
    expect(out.get('s4')).toBe(true);
    expect(marked).toEqual([]);
  });

  it('ignores a NAMESPACE export of the same bare name', () => {
    const { out } = run({
      packages: new Map([['p', '']]),
      namespaceInfoByPackageDir: new Map([['', info({ namedExports: new Set(['f']) })]]),
    });
    expect(out.get('top')).toBe(true);
    expect(out.get('nested')).toBe(false);
    expect(out.get('priv')).toBe(false);
    expect(out.get('pub')).toBe(true);
  });

  it('exports a public member the NAMESPACE does not list, and still matches the rest', () => {
    const { out } = run({
      packages: new Map([['p', '']]),
      namespaceInfoByPackageDir: new Map([['', info()]]),
    });
    expect(out.get('top')).toBe(false);
    expect(out.get('s4')).toBe(false);
    expect(out.get('pub')).toBe(true);
    expect(out.get('field')).toBe(true);
    expect(out.get('priv')).toBe(false);
    expect(out.get('nested')).toBe(false);
  });

  it('applies the member rule when the NAMESPACE was not fully read', () => {
    const { out } = run({
      packages: new Map([['p', '']]),
      namespaceInfoByPackageDir: new Map([['', info({ exportsUnreadable: true })]]),
    });
    expect(out.get('top')).toBe(true);
    expect(out.get('priv')).toBe(false);
    expect(out.get('nested')).toBe(false);
  });
});
