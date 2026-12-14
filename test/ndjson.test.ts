// Tests the pure Ollama wire helpers in src/main/ndjson.ts: NDJSON stream decoding,
// error-message mapping and response normalization.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NdjsonDecoder,
  contextLengthFromModelInfo,
  describeNetworkError,
  friendlyHttpError,
  loadedContextFromPs,
  metricsFromFinalChunk,
  normalizeShow,
  normalizeTags,
  parseErrorBody,
} from '../src/main/ndjson';

const enc = new TextEncoder();

test('decodes lines split across chunks, including a multi-byte character', () => {
  const d = new NdjsonDecoder();
  const bytes = enc.encode('{"a":"ñé"}\n{"b":1}\n');
  const cut = 6; // inside the 2-byte 'ñ'
  assert.deepEqual(d.push(bytes.subarray(0, cut)), []);
  assert.deepEqual(d.push(bytes.subarray(cut)), [{ a: 'ñé' }, { b: 1 }]);
  assert.deepEqual(d.end(), []);
});

test('flushes a trailing line without newline (Ollama error bodies)', () => {
  const d = new NdjsonDecoder();
  assert.deepEqual(d.push(enc.encode('{"error":"\\"llava:7b\\" does not support thinking"}')), []);
  assert.deepEqual(d.end(), [{ error: '"llava:7b" does not support thinking' }]);
});

test('skips blank and non-JSON lines, handles CRLF', () => {
  const d = new NdjsonDecoder();
  assert.deepEqual(d.push(enc.encode('\r\n  \nnot json\n{"x":2}\r\n')), [{ x: 2 }]);
});

test('parseErrorBody', () => {
  assert.equal(parseErrorBody('{"error":"model \'x\' not found"}'), "model 'x' not found");
  assert.equal(parseErrorBody('<html>404</html>'), '');
  assert.equal(parseErrorBody('{"status":"x"}'), '');
});

test('friendlyHttpError maps the documented statuses', () => {
  const host = 'http://127.0.0.1:11434';
  assert.match(friendlyHttpError(404, "model 'qwen:1b' not found", 'qwen:1b', host), /Model "qwen:1b" not found.*ollama pull qwen:1b/);
  assert.match(friendlyHttpError(404, '', 'qwen:1b', host), /HTTP 404.*ollama-host/);
  assert.match(friendlyHttpError(401, 'unauthorized', 'm', host), /ollama signin/);
  const pay = friendlyHttpError(402, 'Add usage credits', 'm:cloud', host);
  assert.match(pay, /subscription or credits/);
  assert.match(pay, /Add usage credits/);
  assert.match(friendlyHttpError(429, '', 'm', host), /rate-limit/);
  assert.equal(friendlyHttpError(400, 'invalid think value', 'm', host), 'Ollama rejected the request: invalid think value');
  assert.match(friendlyHttpError(500, 'boom', 'm', host), /HTTP 500.*boom/);
});

test('describeNetworkError finds codes on cause and inside AggregateError', () => {
  const host = 'http://localhost:11999';
  const aggregate = Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new AggregateError([Object.assign(new Error('x'), { code: 'ECONNREFUSED' })], ''), {}),
  });
  assert.match(describeNetworkError(aggregate, host), /Cannot connect to Ollama at http:\/\/localhost:11999/);
  const direct = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) });
  assert.match(describeNetworkError(direct, host), /Cannot resolve/);
  assert.match(describeNetworkError(new Error('weird'), host), /^weird$/);
  assert.match(describeNetworkError(new TypeError('fetch failed'), host), /Request to Ollama at .* failed/);
});

test('contextLengthFromModelInfo prefers general.architecture, then any *.context_length', () => {
  assert.equal(contextLengthFromModelInfo({ 'general.architecture': 'glm5.2', 'glm5.2.context_length': 1048576 }), 1048576);
  assert.equal(contextLengthFromModelInfo({ 'general.architecture': 'x', 'llama.context_length': 4096 }), 4096);
  assert.equal(contextLengthFromModelInfo({}), 0);
  assert.equal(contextLengthFromModelInfo(null), 0);
});

test('normalizeTags reads capabilities, context and remote; tolerates old Ollama', () => {
  const models = normalizeTags({
    models: [
      { name: 'kimi-k3:cloud', remote_host: 'https://ollama.com', details: { parameter_size: '2.81T', context_length: 1048576 }, capabilities: ['tools', 'thinking'] },
      { name: 'llava:7b', details: { parameter_size: '7B' } },
      { nope: true },
    ],
  });
  assert.deepEqual(models, [
    { name: 'kimi-k3:cloud', parameterSize: '2.81T', capabilities: ['tools', 'thinking'], contextLength: 1048576, remote: true },
    { name: 'llava:7b', parameterSize: '7B', capabilities: [], contextLength: 0, remote: false },
  ]);
  assert.deepEqual(normalizeTags('garbage'), []);
});

test('normalizeShow', () => {
  const d = normalizeShow('glm-5.2:cloud', {
    details: { family: 'glm5.2', families: null, parameter_size: '756b', quantization_level: '' },
    model_info: { 'general.architecture': 'glm5.2', 'glm5.2.context_length': 1048576 },
    capabilities: ['thinking', 'completion', 'tools'],
  });
  assert.equal(d.family, 'glm5.2');
  assert.deepEqual(d.families, []);
  assert.equal(d.contextLength, 1048576);
  assert.equal(d.remote, true); // /api/show has no remote_host: detected from the tag
  assert.deepEqual(d.capabilities, ['thinking', 'completion', 'tools']);
});

test('loadedContextFromPs and metricsFromFinalChunk', () => {
  assert.equal(loadedContextFromPs({ models: [{ name: 'llava:7b', model: 'llava:7b', context_length: 4096 }] }, 'llava:7b'), 4096);
  assert.equal(loadedContextFromPs({ models: [] }, 'llava:7b'), 0);
  assert.equal(loadedContextFromPs({ models: [{ name: 'llava:latest', model: 'llava:latest', context_length: 4096 }] }, 'llava'), 4096);
  assert.equal(loadedContextFromPs({ models: [{ name: 'llava', context_length: 2048 }] }, 'llava:latest'), 2048);
  assert.equal(loadedContextFromPs({ models: [{ name: 'llava:7b', context_length: 4096 }] }, 'llava'), 0);
  const m = metricsFromFinalChunk({ done: true, done_reason: 'length', eval_count: 10, eval_duration: 5, total_duration: 'x' }, 4096);
  assert.equal(m.doneReason, 'length');
  assert.equal(m.evalCount, 10);
  assert.equal(m.totalDuration, 0);
  assert.equal(m.contextLength, 4096);
});
