/**
 * R: an analysis whose package discovery is incomplete logs it once, not once per file.
 *
 * `r-qualified-calls-truncated/` has a package below the discovery depth and several R files;
 * `r-qualified-calls/` is a control whose discovery completes. The capture wraps the whole
 * pipeline, so a report per file or per resolver pass would show as more than one record.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import { FIXTURES, runPipelineFromRepo } from './helpers.js';
import { _captureLogger } from '../../../src/core/logger.js';

beforeAll(() => vi.stubEnv('GITNEXUS_WORKER_READY_TIMEOUT_MS', '60000'));
afterAll(() => vi.unstubAllEnvs());

/** The discovery warnings logged while the pipeline ran over `fixture`. */
async function discoveryWarnings(fixture: string): Promise<string[]> {
  const capture = _captureLogger();
  try {
    await runPipelineFromRepo(path.join(FIXTURES, fixture), () => {});
    return capture
      .records()
      .map((r) => String(r.msg ?? ''))
      .filter((msg) => msg.startsWith('R package discovery is incomplete'));
  } finally {
    capture.restore();
  }
}

describe('R package discovery diagnostic, end to end', () => {
  it('logs once for a package below the depth limit', async () => {
    const warnings = await discoveryWarnings('r-qualified-calls-truncated');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('deep/a/b/c/impl');
  }, 60000);

  it('logs nothing when discovery completes (control)', async () => {
    expect(await discoveryWarnings('r-qualified-calls')).toEqual([]);
  }, 60000);
});
