import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isVectrabotApiMethodAllowed } from '../src/vectrabot-api.js';

test('Vectra API bridge permits chat, status, and bot profile routes only', () => {
  for (const [method, path] of [
    ['GET', '/api/bots'],
    ['GET', '/api/bots/main'],
    ['GET', '/api/threads/thread_123/messages'],
    ['GET', '/api/threads/thread_123/session'],
    ['POST', '/api/bots/main/messages'],
    ['POST', '/api/bots/main/tasks'],
    ['POST', '/api/bots/main/interrupt'],
    ['PATCH', '/api/bots/main'],
    ['PATCH', '/api/bots/main/tasks/thread_123'],
    ['GET', '/api/routines'],
    ['GET', '/api/routines/rtn_abc'],
    ['POST', '/api/routines'],
    ['PATCH', '/api/routines/rtn_abc'],
    ['PUT', '/api/routines/rtn_abc'],
    ['DELETE', '/api/routines/rtn_abc'],
    ['POST', '/api/routines/rtn_abc/run'],
  ]) assert.equal(isVectrabotApiMethodAllowed(method, path), true, `${method} ${path}`);
});

test('Vectra API bridge rejects arbitrary workspace, admin, and write routes', () => {
  for (const [method, path] of [
    ['GET', '/api/health'],
    ['GET', '/api/threads/thread_123/secret'],
    ['POST', '/api/bots/main/profile'],
    ['DELETE', '/api/bots/main'],
    ['PUT', '/api/routines'],
    ['DELETE', '/api/routines'],
    ['POST', '/api/routines/rtn_abc'],
    ['GET', '/api/routines/rtn_abc/run'],
    ['POST', '/api/routines/../run'],
    ['POST', '/v1/chat'],
    ['GET', '/api/bots/../../etc/passwd'],
  ]) assert.equal(isVectrabotApiMethodAllowed(method, path), false, `${method} ${path}`);
});
