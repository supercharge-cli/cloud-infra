import test from 'node:test';
import assert from 'node:assert/strict';
import { singleFlight } from '../src/single-flight.js';

test('20 parallel checks invoke one operation, with no cached readiness afterwards', async () => {
  const session = {};
  let requests = 0;
  const check = singleFlight(async () => ++requests);
  assert.deepEqual(await Promise.all(Array.from({ length: 20 }, () => check(session))), Array(20).fill(1));
  assert.equal(await check(session), 2);
});

test('unrelated session objects never share a result', async () => {
  const one = { owner: 'a' };
  const two = { owner: 'b' };
  let requests = 0;
  const check = singleFlight(async (key: typeof one) => {
    requests++;
    return key.owner;
  });
  assert.deepEqual(await Promise.all([check(one), check(two), check(one)]), ['a', 'b', 'a']);
  assert.equal(requests, 2);
});

test('failure rejects current waiters and permits the next call to retry', async () => {
  const session = {};
  let requests = 0;
  const check = singleFlight(async () => {
    if (++requests === 1) throw new Error('temporarily unavailable');
    return 'ready';
  });
  const result = await Promise.allSettled([check(session), check(session)]);
  assert.equal(requests, 1);
  assert.deepEqual(result.map((item) => item.status), ['rejected', 'rejected']);
  assert.equal(await check(session), 'ready');
});
