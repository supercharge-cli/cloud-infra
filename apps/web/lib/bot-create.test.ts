import assert from 'node:assert/strict';
import { test } from 'node:test';
const { BotPolicyError, agentMayCreateTeammates, botModel } = await import(new URL('./bot-policy.ts', import.meta.url).href);

test('any workspace agent may create a teammate', () => {
  assert.equal(agentMayCreateTeammates('main'), true);
  assert.equal(agentMayCreateTeammates('scout'), true);
  assert.equal(agentMayCreateTeammates('research_1'), true);
  assert.equal(agentMayCreateTeammates(''), false);
  assert.equal(agentMayCreateTeammates('../main'), false);
});

test('settings.model accepts a model id and rejects control characters', () => {
  assert.equal(botModel('claude-sonnet'), 'claude-sonnet');
  assert.equal(botModel('  gpt  '), 'gpt');
  assert.equal(botModel(''), '');
  assert.throws(() => botModel('bad\nmodel'), BotPolicyError);
  assert.throws(() => botModel('x'.repeat(201)), BotPolicyError);
});
