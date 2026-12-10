/**
 * R name binding, table driven: which definition of `helper` the call in a snippet reaches.
 *
 * Fixture `r-binding-truth/cases.json`. Every snippet starts with an enclosing
 * `helper <- function()` and binds the name again by one of `assign`, `delayedAssign`,
 * `list2env`, `with(list())` or a local function literal, in one of many contexts. `r` records
 * what R 4.6.1 ran (`outer`, `local`, `identity`, `g` (the top-level `g`), `formal`, `error`,
 * `not called`, joined with `+`); `expect` is the 1-based line of the definition the one edge must
 * reach, or null for no edge. Where `expect` differs from `r` the difference is a known limit of
 * the R support. The result of row 204 (`isolate`) needs shiny attached (R 4.6.1, shiny 1.14.0).
 *
 * Each snippet is a repository of its own, so same-named definitions of two snippets cannot join.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURES, getRelationships, runPipelineFromRepo } from './helpers.js';

interface TruthCase {
  readonly id: string;
  readonly name: string;
  readonly src: string;
  readonly r: string;
  readonly expect: number | null;
}

const cases = JSON.parse(
  fs.readFileSync(path.join(FIXTURES, 'r-binding-truth/cases.json'), 'utf8'),
) as TruthCase[];

beforeAll(() => vi.stubEnv('GITNEXUS_WORKER_READY_TIMEOUT_MS', '60000'));
afterAll(() => vi.unstubAllEnvs());

/** The 1-based lines of the `helper` definitions that CALLS edges reach, sorted. */
async function reached(source: string): Promise<number[]> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r-binding-truth-'));
  try {
    fs.writeFileSync(path.join(root, 'a.R'), source);
    const result = await runPipelineFromRepo(root, () => {});
    const lines = getRelationships(result, 'CALLS')
      .map((e) => e.rel.targetId)
      .filter((id) => /(^|[:.])helper([@#]|$)/.test(id))
      // A later definition of a name carries `@row:column` (0-based row); the first is bare.
      .map((id) => Number(/helper@(\d+):\d+$/.exec(id)?.[1] ?? 0) + 1);
    return [...new Set(lines)].sort((a, b) => a - b);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('R binding truth table', () => {
  it.each(cases)(
    '$id $name',
    async ({ src, expect: line }) => {
      expect(await reached(src)).toEqual(line === null ? [] : [line]);
    },
    60000,
  );
});
