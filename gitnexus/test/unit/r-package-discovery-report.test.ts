/**
 * R package discovery says so when it is incomplete.
 *
 * `loadRPackageConfig` sets `truncated` (and `discoveryGap`, the reason) when a package may be
 * hiding beyond the walk's bounds; `reportRDiscoveryGaps` turns that into one warning. A
 * complete discovery logs nothing, however deep the empty subtrees. The once-per-analysis
 * property is pinned end to end in `test/integration/resolvers/r-package-discovery-report.test.ts`.
 *
 * Every test builds a real temporary tree.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanupTempDirSync } from '../helpers/test-db.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  loadRPackageConfig,
  reportRDiscoveryGaps,
  type RPackageConfig,
} from '../../src/core/ingestion/languages/r/package-config.js';
import { _captureLogger } from '../../src/core/logger.js';

let tmp: string;
let counter = 0;

const source = (name: string): string => `Package: ${name}\nVersion: 1.0\n`;

async function write(root: string, rel: string, content: string): Promise<void> {
  const full = path.join(root, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
}

/** A repository whose own package is `mine`, at the root. */
async function newRepo(): Promise<string> {
  const root = path.join(tmp, `repo${counter++}`);
  await write(root, 'DESCRIPTION', source('mine'));
  return root;
}

/** The messages the reporter logs for `config`. */
function reported(config: RPackageConfig): string[] {
  const capture = _captureLogger();
  try {
    reportRDiscoveryGaps(config);
    return capture.records().map((r) => String(r.msg ?? ''));
  } finally {
    capture.restore();
  }
}

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gn-r-report-'));
});
afterAll(() => {
  cleanupTempDirSync(tmp);
});

describe('discovery diagnostic', () => {
  it('names a package beyond the depth limit, and the bounds', async () => {
    const root = await newRepo();
    await write(root, 'a/b/c/d/DESCRIPTION', source('deep'));
    const cfg = await loadRPackageConfig(root);
    expect(cfg.truncated).toBe(true);
    expect(cfg.discoveryGap).toMatchObject({
      unreadablePath: false,
      scanBudgetExceeded: false,
      undiscoveredPackageCount: 1,
      undiscoveredPackageDirs: ['a/b/c/d'],
    });
    const messages = reported(cfg);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('R package discovery is incomplete');
    expect(messages[0]).toContain('a/b/c/d');
    expect(messages[0]).toContain('depth 3');
    expect(messages[0]).toContain('200 directories');
  });

  it('reports a package the directory cap cut off', async () => {
    const root = await newRepo();
    for (let i = 0; i < 199; i++) {
      await fs.mkdir(path.join(root, `filler${String(i).padStart(3, '0')}`));
    }
    await write(root, 'zz_hidden/DESCRIPTION', source('hidden'));
    const cfg = await loadRPackageConfig(root);
    expect(cfg.packages.has('hidden')).toBe(false);
    expect(cfg.discoveryGap?.undiscoveredPackageDirs).toEqual(['zz_hidden']);
    expect(reported(cfg)).toHaveLength(1);
  }, 30000);

  it('lists at most five undiscovered package directories and counts the rest', async () => {
    const root = await newRepo();
    for (let i = 0; i < 7; i++) {
      await write(root, `a/b/c/d/p${String(i)}/DESCRIPTION`, source(`deep${String(i)}`));
    }
    const cfg = await loadRPackageConfig(root);
    expect(cfg.discoveryGap?.undiscoveredPackageCount).toBe(7);
    expect(cfg.discoveryGap?.undiscoveredPackageDirs).toHaveLength(5);
    expect(reported(cfg)[0]).toContain('and 2 more');
  });

  it('reports a scan that ran out of its budget', async () => {
    const root = await newRepo();
    const big = path.join(root, 'a', 'b', 'c', 'd', 'zzz');
    await fs.mkdir(big, { recursive: true });
    await Promise.all(
      Array.from({ length: 5200 }, (_, i) => fs.mkdir(path.join(big, `d${String(i)}`))),
    );
    const cfg = await loadRPackageConfig(root);
    expect(cfg.discoveryGap).toMatchObject({
      scanBudgetExceeded: true,
      undiscoveredPackageCount: 0,
    });
    const messages = reported(cfg);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('5000-directory budget');
  }, 30000);

  it('logs nothing when discovery is complete, even with an empty subtree below the bound', async () => {
    const root = await newRepo();
    await fs.mkdir(path.join(root, 'a/b/c/d/e'), { recursive: true });
    const cfg = await loadRPackageConfig(root);
    expect(cfg.truncated).toBe(false);
    expect(cfg.discoveryGap).toBeUndefined();
    expect(reported(cfg)).toEqual([]);
  });

  it('logs nothing for a hand-built config that never scanned', () => {
    expect(reported({ packages: new Map(), namespaceInfoByPackageDir: new Map() })).toEqual([]);
  });

  it('does not count a package at the depth limit as a gap (control)', async () => {
    const root = await newRepo();
    await write(root, 'a/b/c/DESCRIPTION', source('edge'));
    const cfg = await loadRPackageConfig(root);
    expect(cfg.packages.get('edge')).toBe('a/b/c');
    expect(reported(cfg)).toEqual([]);
  });
});
