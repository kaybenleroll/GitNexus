import { describe, expect, it } from 'vitest';
import { R_SCOPE_QUERY } from '../../src/core/ingestion/languages/r/query.js';
import { R_BLOCK_SCOPE_CALLS } from '../../src/core/ingestion/languages/r/block-scope.js';

describe('R block-scope call list', () => {
  it('is the allow-list of both @scope.block patterns in the scope query', () => {
    const lists = [...R_SCOPE_QUERY.matchAll(/@_blkfn(?:_ns)?\s+"\^\(([a-z_|]+)\)\$"/g)].map(
      (m) => m[1],
    );
    expect(lists).toHaveLength(2);
    const expected = [...R_BLOCK_SCOPE_CALLS].join('|');
    for (const list of lists) expect(list).toBe(expected);
  });
});
