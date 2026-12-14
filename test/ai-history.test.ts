// Tests the pure history helpers used by the AI sessions (src/main/ai-history.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_ANSWER,
  compactTurns,
  normalizeToolCall,
  parseToolArguments,
  prepareChatHistory,
  toolPreview,
  trimToTurns,
} from '../src/main/ai-history';
import type { ChatMessage } from '../src/main/ollama';

const u = (content: string): ChatMessage => ({ role: 'user', content });
const a = (content: string): ChatMessage => ({ role: 'assistant', content });

const toolTurn: ChatMessage[] = [
  u('weather?'),
  { role: 'assistant', content: '', thinking: 'need search', tool_calls: [{ function: { name: 'web_search', arguments: { query: 'w' } } }] },
  { role: 'tool', tool_name: 'web_search', content: 'results...' },
  a('Sunny.'),
];

test('trimToTurns drops whole turns and never starts with a non-user message', () => {
  const h = [u('1'), a('1'), u('2'), a('2'), u('3'), a('3')];
  assert.deepEqual(trimToTurns(h, 4), [u('2'), a('2'), u('3'), a('3')]);
  assert.deepEqual(trimToTurns(h, 3), [u('3'), a('3')]);
  assert.deepEqual(trimToTurns(h, 10), h);
  assert.deepEqual(trimToTurns([a('orphan'), { role: 'tool', content: 'x' }, u('q'), a('r')], 10), [u('q'), a('r')]);
  // a long tool turn is dropped as a whole, not cut in the middle
  assert.deepEqual(trimToTurns([...toolTurn, u('next'), a('ok')], 5), [u('next'), a('ok')]);
  assert.deepEqual(trimToTurns([], 4), []);
});

test('compactTurns keeps user + final answer, drops tool traffic and thinking', () => {
  assert.deepEqual(compactTurns([...toolTurn, u('bye'), a('Bye!')]), [u('weather?'), a('Sunny.'), u('bye'), a('Bye!')]);
  // a turn without a final answer still gets an assistant message, preserving alternation
  assert.deepEqual(compactTurns([u('x'), toolTurn[1], toolTurn[2]]), [u('x'), a(NO_ANSWER)]);
});

test('prepareChatHistory leaves room for the new user message', () => {
  const h: ChatMessage[] = [];
  for (let i = 0; i < 30; i++) h.push(u(String(i)), a(String(i)));
  const out = prepareChatHistory(h, 40);
  assert.equal(out.length, 38);
  assert.equal(out[0].role, 'user');
  assert.equal(out[out.length - 1].content, '29');
});

test('parseToolArguments accepts objects and JSON strings only', () => {
  assert.deepEqual(parseToolArguments({ query: 'x' }), { query: 'x' });
  assert.deepEqual(parseToolArguments('{"url":"https://a"}'), { url: 'https://a' });
  assert.deepEqual(parseToolArguments('not json'), {});
  assert.deepEqual(parseToolArguments('[1]'), {});
  assert.deepEqual(parseToolArguments(null), {});
  assert.deepEqual(parseToolArguments(42), {});
});

test('normalizeToolCall keeps id/index and turns string arguments into an object', () => {
  assert.deepEqual(
    normalizeToolCall({ id: 'call_1', function: { index: 0, name: 'fetch_url', arguments: '{"url":"https://a"}' } }),
    { id: 'call_1', function: { index: 0, name: 'fetch_url', arguments: { url: 'https://a' } } },
  );
});

test('toolPreview', () => {
  assert.equal(toolPreview('short'), 'short');
  assert.equal(toolPreview('x'.repeat(301)), 'x'.repeat(300) + '…');
});
