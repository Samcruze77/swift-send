// pricing.test.ts only exports the suite (the browser pricing modal imports it, so it must stay free of
// Node-only imports). This file executes it under the Node test runner; before, nothing ever ran it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPricingEngineTests } from './pricing.test';

test('pricing engine suite', async () => {
  const summary = await runPricingEngineTests();
  const failed = summary.results.filter((r) => !r.passed);
  assert.equal(failed.length, 0, JSON.stringify(failed, null, 2));
  assert.ok(summary.totalTests > 5);
});
