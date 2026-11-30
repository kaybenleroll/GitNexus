/**
 * Dropped R qualified call sites are counted, by reason.
 *
 * A site that `populateRQualifiedCalls` drops (`ext::fmt()` for a certainly external package,
 * a duplicate definition, ...) leaves resolution with no outcome, so the shared
 * `fallback-refused` metric cannot tell it from a call that never existed. The pass keeps an
 * R-owned tally (`rQualifiedDropCounts`) and prints it when
 * `GITNEXUS_DEBUG_R_QUALIFIED_DROPS=1`. No shared type or shared ingestion code is involved.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import { FIXTURES, type PipelineResult, runPipelineFromRepo } from './helpers.js';
import {
  formatRQualifiedDropCounts,
  logRQualifiedDrops,
  rQualifiedDropCounts,
} from '../../../src/core/ingestion/languages/r/qualified-call.js';

beforeAll(() => vi.stubEnv('GITNEXUS_WORKER_READY_TIMEOUT_MS', '60000'));
afterAll(() => vi.unstubAllEnvs());

describe('R qualified drop counts', () => {
  describe('discovery completes (r-qualified-calls)', () => {
    let result: PipelineResult;
    beforeAll(async () => {
      result = await runPipelineFromRepo(path.join(FIXTURES, 'r-qualified-calls'), () => {});
    }, 60000);

    it('counts external and duplicate-definition drops apart', () => {
      expect(result).toBeDefined();
      const counts = rQualifiedDropCounts();
      // external_calls.R: dplyr::filter, dplyr::mutate, dplyr:::internal_helper.
      expect(counts.byReason.external).toBe(3);
      // duplicate_calls.R: duplib::twice (same file twice), duplib::across (two files).
      expect(counts.byReason['duplicate-definition']).toBe(2);
      expect(counts.byReason['unknown-locality']).toBe(0);
      expect(counts.total).toBe(Object.values(counts.byReason).reduce((sum, n) => sum + n, 0));
    });
  });

  describe('discovery truncated (r-qualified-calls-truncated)', () => {
    let result: PipelineResult;
    beforeAll(async () => {
      result = await runPipelineFromRepo(
        path.join(FIXTURES, 'r-qualified-calls-truncated'),
        () => {},
      );
    }, 60000);

    it('keeps the sites of unknown locality for the name guess, dropping only those a decoy claims', () => {
      expect(result).toBeDefined();
      const counts = rQualifiedDropCounts();
      // invisiblepkg::unk_fn and dplyr::filter: both have a same-file definition of the name, so
      // the caller's own scope claims it; pathpkg::path_fn is local through its R/ directory.
      expect(counts.byReason['caller-claims-name']).toBe(2);
      expect(counts.byReason['unknown-locality']).toBe(0);
      expect(counts.byReason.external).toBe(0);
      expect(counts.keptUnknownLocality).toBe(0);
      expect(counts.total).toBe(2);
    });

    it('counts a kept unknown-locality site and a different-package veto apart (description-forms)', async () => {
      await runPipelineFromRepo(
        path.join(FIXTURES, 'r-qualified-calls-description-forms'),
        () => {},
      );
      const counts = rQualifiedDropCounts();
      // ghostpkg::inner_fn: inner_fn sits under innerpkg's DESCRIPTION.
      expect(counts.byReason['other-package']).toBe(1);
      // invisiblepkg::unk_fn (the caller file defines unk_fn) and shadowpkg::shadow_fn (the caller
      // binds it locally).
      expect(counts.byReason['caller-claims-name']).toBe(2);
      // loosepkg::loose_fn and dupepkg::dup_fn reach the name guess (the latter is ambiguous there).
      expect(counts.keptUnknownLocality).toBe(2);
      expect(counts.byReason['unknown-locality']).toBe(0);
    });

    it('replaces the tally on the next pass instead of accumulating', async () => {
      await runPipelineFromRepo(path.join(FIXTURES, 'r-no-description'), () => {});
      const counts = rQualifiedDropCounts();
      expect(counts.byReason['caller-claims-name']).toBe(0);
      expect(counts.byReason.external).toBeGreaterThan(0);
    });
  });

  describe('private names and missing definitions (r-qualified-exports)', () => {
    it('counts a not-exported name and a name no package defines', async () => {
      await runPipelineFromRepo(path.join(FIXTURES, 'r-qualified-exports'), () => {});
      const counts = rQualifiedDropCounts();
      expect(counts.byReason['not-exported']).toBeGreaterThan(0);
      expect(counts.byReason['no-definition']).toBeGreaterThan(0);
    });
  });

  describe('debug output', () => {
    const counts = {
      total: 5,
      keptUnknownLocality: 0,
      byReason: {
        external: 3,
        'unknown-locality': 0,
        'other-package': 0,
        'caller-claims-name': 0,
        'duplicate-definition': 2,
        'not-exported': 0,
        'no-definition': 0,
      },
    } as const;

    it('formats the total and the non-zero reasons', () => {
      expect(formatRQualifiedDropCounts(counts)).toBe(
        'r qualified calls: 5 sites dropped (external 3, duplicate-definition 2)',
      );
      expect(
        formatRQualifiedDropCounts({
          total: 1,
          keptUnknownLocality: 0,
          byReason: { ...counts.byReason, external: 1, 'duplicate-definition': 0 },
        }),
      ).toBe('r qualified calls: 1 site dropped (external 1)');
      expect(
        formatRQualifiedDropCounts({
          total: 1,
          keptUnknownLocality: 2,
          byReason: {
            ...counts.byReason,
            'other-package': 1,
            external: 0,
            'duplicate-definition': 0,
          },
        }),
      ).toBe(
        'r qualified calls: 1 site dropped (other-package 1); 2 of unknown locality kept for the name guess',
      );
    });

    it('writes one line only when debug is enabled and a site was dropped', async () => {
      await runPipelineFromRepo(path.join(FIXTURES, 'r-no-description'), () => {});
      const lines: string[] = [];
      logRQualifiedDrops({ isLevelEnabled: () => false, debug: (m) => lines.push(m) });
      expect(lines).toEqual([]);
      logRQualifiedDrops({ isLevelEnabled: () => true, debug: (m) => lines.push(m) });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^r qualified calls: \d+ sites? dropped \(external \d+\)$/);
    });
  });
});
