import assert from 'node:assert/strict';
import { test } from 'node:test';
const { groupMessageView, resolveGroupTargets } = await import(new URL('./group-routing.ts', import.meta.url).href);

const bots = [
  { id: 'main', name: 'Chief' },
  { id: 'scout', name: 'Scout' },
  { id: 'research_1', name: 'Research Lead' },
];

test('routes an @mention by name or id and falls back to main', () => {
  assert.deepEqual(resolveGroupTargets('Ask @Scout about the log', [], bots), ['scout']);
  assert.deepEqual(resolveGroupTargets('ping @research_1', undefined, bots), ['research_1']);
  assert.deepEqual(resolveGroupTargets('@Research Lead and @Chief', [], bots), ['research_1', 'main']);
  assert.deepEqual(resolveGroupTargets('hello everyone', [], bots), ['main']);
  assert.deepEqual(resolveGroupTargets('@Scouting trip', [], bots), ['main']);
});

test('explicit mention ids are routed even without an @ in the text', () => {
  assert.deepEqual(resolveGroupTargets('status please', ['scout', 'missing'], bots), ['scout']);
});

test('group replies keep the speaking bot id and name', () => {
  assert.deepEqual(groupMessageView('bot', bots[1]), { senderBotId: 'scout', senderName: 'Scout' });
  assert.deepEqual(groupMessageView('user', bots[1]), { senderBotId: null, senderName: null });
});
