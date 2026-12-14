import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveReattachedRuntime } from '../src/runtime-reattach.js';

const known = { supercharge: ['sc-base', 'sc-large'], xibecode: ['legacy'] };
test('recovers a Supercharge VM even when the first post-restart caller defaults to legacy', () => {
  assert.equal(resolveReattachedRuntime('sc-base', 'xibecode', known), 'supercharge');
  assert.equal(resolveReattachedRuntime('sc-large', 'xibecode', known), 'supercharge');
});
test('does not reinterpret a recognized legacy VM as Supercharge', () => {
  assert.equal(resolveReattachedRuntime('legacy', 'supercharge', known), 'xibecode');
});
test('keeps the existing requested-runtime fallback for unmapped or ambiguous templates', () => {
  assert.equal(resolveReattachedRuntime(undefined, 'supercharge', known), 'supercharge');
  assert.equal(resolveReattachedRuntime('custom', 'xibecode', known), 'xibecode');
  assert.equal(resolveReattachedRuntime('shared', 'xibecode', {supercharge:['shared'],xibecode:['shared']}), 'xibecode');
});
