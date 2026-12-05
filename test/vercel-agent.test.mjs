import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { makeHandler } from '../api/hypothesize.js';
import { getEvidence } from '../agent/core.mjs';

const body = { initial: { '#field': { name: '', role: 'textbox', visible: true } }, observations: [] };
const output = { hypotheses: [{ check: 'field-name', target: '#field', severity: 4, evidenceId: 'S1', quote: '"name":""' }], steps: [] };
const env = {
  VERCEL: '1', FIXPROOF_MODEL_API_KEY: 'dummy-model-key', FIXPROOF_MODEL_ID: 'dummy-model',
  FIXPROOF_BUDGET_REDIS_URL: 'https://budget.example/', FIXPROOF_BUDGET_REDIS_TOKEN: 'dummy-redis-secret',
};
const redis = result => ({ ok: true, json: async () => ({ result }) });
const model = (packet = output) => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(packet) } }] }) });
function localTransport(fn) {
  const calls = [];
  const fetcher = async (url, request) => {
    const call = { url, ...request, data: JSON.parse(request.body) };
    calls.push(call);
    return fn(call);
  };
  return { calls, fetcher };
}
async function invoke(handler, { ip = '192.0.2.1', headers = {}, raw = body, method = 'POST' } = {}) {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.code = n; return this; }, json(o) { this.payload = o; return this; } };
  await handler({ method, headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': ip, ...headers }, body: raw }, res);
  return res;
}

test('tokenless handler charges one two-key reservation before returning only unverified live hypotheses', async () => {
  const seen = localTransport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 11, 12, 3, 4]) : model());
  const out = await invoke(makeHandler({ env, fetcher: seen.fetcher }));
  assert.equal(out.code, 200);
  assert.deepEqual(out.payload, { mode: 'LIVE_HYPOTHESES_ONLY', ...output, verified: false,
    budget: [{ globalBefore: 11, globalAfter: 12, ipBefore: 3, ipAfter: 4 }] });
  assert.equal(out.headers['Cache-Control'], 'no-store');
  assert.equal(seen.calls.length, 2);
  const [budget, provider] = seen.calls;
  assert.equal(budget.url, env.FIXPROOF_BUDGET_REDIS_URL);
  assert.equal(budget.headers.Authorization, `Bearer ${env.FIXPROOF_BUDGET_REDIS_TOKEN}`);
  assert.equal(budget.redirect, 'error');
  assert.equal(budget.data[0], 'EVAL');
  assert.equal(String(budget.data[2]), '2');
  assert.match(budget.data[3], /^fixproof:model:utc:\d{4}-\d{2}-\d{2}$/);
  assert.match(budget.data[4], /^fixproof:model:utc:\d{4}-\d{2}-\d{2}:ip:[a-f0-9]{64}$/);
  assert.deepEqual(budget.data.slice(5, 7).map(Number), [60, 5]);
  assert.doesNotMatch(budget.body, /192\.0\.2\.1/);
  assert.equal(provider.headers.Authorization, `Bearer ${env.FIXPROOF_MODEL_API_KEY}`);
  assert.doesNotMatch(provider.body, /192\.0\.2\.1|dummy-redis-secret/);
});

async function replayRecord() {
  const rubric = await readFile(new URL('../RUBRIC.md', import.meta.url), 'utf8');
  return {
    source: 'LIVE_HYPOTHESES_ONLY',
    requestSha256: createHash('sha256').update(JSON.stringify([getEvidence(body), rubric])).digest('hex'),
    model: 'test-recorded-model', recordedAt: '2026-01-01T00:00:00.000Z', output,
  };
}

test('falls back to an exact, validated replay record without calling a model', async () => {
  // In-memory format test only; this synthetic packet is never bundled or served.
  const record = await replayRecord();
  const readReplay = async () => JSON.stringify({ version: 1, records: [record] });
  const seen = localTransport(() => redis(2));
  const handler = makeHandler({ env, fetcher: seen.fetcher, readReplay });
  const out = await invoke(handler);
  assert.equal(out.code, 200);
  assert.deepEqual(out.payload, { mode: 'REPLAY', ...output, verified: false, replay: { model: record.model, recordedAt: record.recordedAt } });
  assert.equal(seen.calls.length, 1);
  assert.equal(seen.calls[0].url, env.FIXPROOF_BUDGET_REDIS_URL);
  assert.equal(out.headers['Cache-Control'], 'no-store');
  const mismatch = await invoke(handler, { raw: { ...body, initial: { '#field': { name: 'different' } } } });
  assert.equal(mismatch.code, 429);
  assert.deepEqual(mismatch.payload, { code: 'MODEL_BUDGET_EXHAUSTED' });
});

test('untrusted, ambiguous, malformed or missing IPs never reach storage', async () => {
  const seen = localTransport(() => redis(1));
  for (const [variables, options] of [
    [{ ...env, VERCEL: undefined }, {}], [{ ...env, VERCEL_ENV: 'development' }, {}],
    [env, { ip: null, headers: { 'x-forwarded-for': '192.0.2.2', 'x-real-ip': '192.0.2.2', 'cf-connecting-ip': '192.0.2.2' } }],
    ...['192.0.2.1, 192.0.2.2', ['192.0.2.1'], '192.0.2.1:80', '[2001:db8::1]', 'fe80::1%eth0', '192.000.2.1'].map(ip => [env, {ip}]),
  ]) {
    const out = await invoke(makeHandler({env: variables, fetcher: seen.fetcher}), options);
    assert.deepEqual([out.code, out.payload], [503, { code: 'MODEL_TRUSTED_IP_REQUIRED' }]);
  }
  assert.deepEqual(seen.calls, []);
});

test('canonical IPv6 and IPv4 mapped aliases share keys; spoofable headers do not affect them', async () => {
  const seen = localTransport(() => redis(0));
  let time = Date.parse('2026-01-01T23:59:59.999Z');
  const handler = makeHandler({env, fetcher: seen.fetcher, now: () => time});
  for (const [i, ip] of ['2001:0DB8:0000:0000:0000:0000:0000:0001', '2001:db8::1', '192.0.2.1', '::ffff:192.0.2.1', '::FFFF:C000:0201'].entries()) {
    const out = await invoke(handler, {ip, headers: {'x-forwarded-for': `192.0.2.${20 + i}`}});
    assert.equal(out.code, 429);
  }
  time++;
  assert.equal((await invoke(handler, {ip: '192.0.2.1'})).code, 429);
  const keys = seen.calls.map(c => c.data[4]);
  assert.deepEqual(keys, [keys[0], keys[0], keys[2], keys[2], keys[2], keys[5]]);
  assert.equal(new Set(keys).size, 3);
  assert.equal(seen.calls[0].data[3], 'fixproof:model:utc:2026-01-01');
  assert.equal(seen.calls[0].data[7], Date.parse('2026-01-01') / 1000);
  assert.equal(seen.calls[5].data[3], 'fixproof:model:utc:2026-01-02');
  assert.notEqual(keys[5].split(':').at(-1), keys[2].split(':').at(-1));
});

test('whole config pairs are recognized; invalid config never calls storage or model', async () => {
  const { FIXPROOF_BUDGET_REDIS_URL: url, FIXPROOF_BUDGET_REDIS_TOKEN: token, ...minimal } = env;
  for (const prefix of ['UPSTASH_REDIS_REST', 'KV_REST_API']) {
    const seen = localTransport(c => c.url === url ? redis([1, 0, 1, 0, 1]) : model());
    const variables = { ...minimal, [`${prefix}_URL`]: url, [`${prefix}_TOKEN`]: token, FIXPROOF_DAILY_CALL_LIMIT: '99' };
    assert.equal((await invoke(makeHandler({ env: variables, fetcher: seen.fetcher }))).code, 200);
    assert.deepEqual(seen.calls[0].data.slice(5, 7), [60, 5]);
  }
  const seen = localTransport(() => model());
  for (const [variables, code] of [
    [minimal, 'MODEL_DISTRIBUTED_BUDGET_REQUIRED'],
    [{ ...env, FIXPROOF_BUDGET_REDIS_URL: 'http://insecure.example' }, 'MODEL_DISTRIBUTED_BUDGET_REQUIRED'],
    [{ ...env, FIXPROOF_BUDGET_REDIS_URL: undefined, UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token }, 'MODEL_DISTRIBUTED_BUDGET_REQUIRED'],
    [{ ...env, FIXPROOF_MODEL_API_KEY: undefined }, 'MODEL_KEY_REQUIRED'],
    [{ ...env, FIXPROOF_MODEL_ID: undefined }, 'MODEL_ID_REQUIRED'],
  ]) {
    const out = await invoke(makeHandler({ env: variables, fetcher: seen.fetcher }));
    assert.deepEqual([out.code, out.payload], [503, {code}]);
  }
  assert.deepEqual(seen.calls, []);
});

test('ambiguous or denied reservations never reach the model', async () => {
  for (const [respond, status, code] of [
    [() => redis(0), 429, 'MODEL_BUDGET_EXHAUSTED'], [() => redis(2), 429, 'MODEL_BUDGET_EXHAUSTED'],
    [() => redis(3), 503, 'MODEL_BUDGET_UNAVAILABLE'], [() => redis('1'), 503, 'MODEL_BUDGET_UNAVAILABLE'],
    ...[1, [1, 0, 1, 0], [1, 0, 2, 0, 1], [1, 60, 61, 0, 1], [1, 59, 60, 5, 6],
      [1, '1', 2, 0, 1], [1, 0, 1, 1, 2], [1, 0, 1, -1, 0], [0, 0, 1, 0, 1],
    ].map(result => [() => redis(result), 503, 'MODEL_BUDGET_UNAVAILABLE']),
    [() => ({ok: false}), 503, 'MODEL_BUDGET_UNAVAILABLE'],
    [() => ({ok: true, json: async () => ({result: 1, error: 'redis-secret'})}), 503, 'MODEL_BUDGET_UNAVAILABLE'],
    [() => { throw new Error('private-url'); }, 503, 'MODEL_BUDGET_UNAVAILABLE'],
  ]) {
    const seen = localTransport(respond);
    const out = await invoke(makeHandler({env, fetcher: seen.fetcher}));
    assert.deepEqual([out.code, out.payload], [status, {code}]);
    assert.deepEqual(seen.calls.map(c => c.url), [env.FIXPROOF_BUDGET_REDIS_URL]);
  }
});

test('a schema retry needs a fresh atomic reservation and stops on IP exhaustion', async () => {
  let reservations = 0;
  const seen = localTransport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis(++reservations === 1 ? [1, 4, 5, 4, 5] : 2) : model({ malformed: true }));
  const out = await invoke(makeHandler({env, fetcher: seen.fetcher}));
  assert.deepEqual([out.code, out.payload], [429, { code: 'MODEL_BUDGET_EXHAUSTED' }]);
  assert.deepEqual(seen.calls.map(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? 'budget' : 'model'), ['budget', 'model', 'budget']);
  assert.equal(seen.calls[0].data[4], seen.calls[2].data[4]);
});

test('a successful hypothesis retry returns both atomic receipts in dispatch order', async () => {
  const replies = [redis([1, 8, 9, 1, 2]), model({ malformed: true }), redis([1, 13, 14, 2, 3]), model()];
  const seen = localTransport(() => replies.shift());
  const out = await invoke(makeHandler({env, fetcher: seen.fetcher}));
  assert.equal(out.code, 200);
  assert.deepEqual(out.payload.budget, [
    { globalBefore: 8, globalAfter: 9, ipBefore: 1, ipAfter: 2 },
    { globalBefore: 13, globalAfter: 14, ipBefore: 2, ipAfter: 3 },
  ]);
  assert.deepEqual(seen.calls.map(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? 'budget' : 'model'), ['budget', 'model', 'budget', 'model']);
});

test('guided diagnosis never dispatches a schema retry', async () => {
  const seen = localTransport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 8, 9, 1, 2]) : model({ malformed: true }));
  const handler = makeHandler({env, fetcher: seen.fetcher, readReplay: async () => ''});
  const out = await invoke(handler, {headers: {'x-fixproof-guided': '1'}});
  assert.deepEqual([out.code, out.payload], [503, {code: 'MODEL_SCHEMA'}]);
  assert.deepEqual(seen.calls.map(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? 'budget' : 'model'), ['budget', 'model']);
});

test('invalid guided diagnosis headers fail before storage, model or replay', async () => {
  const seen = localTransport(() => { throw new Error('unexpected transport'); });
  let replayReads = 0;
  const handler = makeHandler({env, fetcher: seen.fetcher, readReplay: async () => { replayReads++; }});
  for (const flag of ['0', '', ' 1 ', '1, 1', ['1'], true, null]) {
    const out = await invoke(handler, {headers: {'x-fixproof-guided': flag}});
    assert.deepEqual([out.code, out.payload], [400, {code: 'INVALID_GUIDED_HEADER'}]);
  }
  assert.deepEqual(seen.calls, []);
  assert.equal(replayReads, 0);
});

test('parallel requests across handlers share one admission gate per model attempt', async () => {
  // Mock the Redis REST boundary's atomic reservation result, not the handler.
  const counters = new Map();
  let dispatched = 0;
  const seen = localTransport(c => {
    if (c.url !== env.FIXPROOF_BUDGET_REDIS_URL) { dispatched++; return model(); }
    const [command, , keyCount, global, ip, maxGlobal, maxIP] = c.data;
    assert.deepEqual([command, keyCount, maxGlobal, maxIP], ['EVAL', 2, 60, 5]);
    const total = counters.get(global) ?? 0;
    const client = counters.get(ip) ?? 0;
    if (total >= maxGlobal) return redis(0);
    if (client >= maxIP) return redis(2);
    counters.set(global, total + 1);
    counters.set(ip, client + 1);
    return redis([1, total, total + 1, client, client + 1]);
  });
  const makeShared = () => makeHandler({env, fetcher: seen.fetcher, now: () => Date.parse('2026-01-01')});
  const handlers = [makeShared(), makeShared()];
  const burst = (ip, n) => Promise.all(Array.from({length: n}, (_, i) => invoke(handlers[i % 2], {ip})));
  const same = await burst('192.0.2.1', 12);
  assert.deepEqual([same.filter(r => r.code === 200).length, same.filter(r => r.code === 429).length], [5, 7]);
  const many = await Promise.all(Array.from({length: 12}, (_, i) => burst(`192.0.2.${i + 2}`, 5)));
  assert.deepEqual([many.flat().filter(r => r.code === 200).length, many.flat().filter(r => r.code === 429).length], [55, 5]);
  const [denied] = await burst('192.0.2.99', 1);
  assert.equal(denied.code, 429);
  assert.equal(dispatched, 60);
  assert.equal(counters.get('fixproof:model:utc:2026-01-01'), 60);
});

test('replay rejects mock provenance, duplicate records, ungrounded packets, and malformed archives', async () => {
  const record = await replayRecord();
  const ungrounded = { ...record, output: { ...output, hypotheses: [{ ...output.hypotheses[0], quote: 'nonexistent quote' }] } };
  const seen = localTransport(() => redis(2));
  for (const reply of [
    '{', { version: 2, records: [record] }, { version: 1, records: [record, record] },
    { version: 1, records: [{ ...record, source: 'MOCK' }] }, { version: 1, records: [ungrounded] },
    { version: 1, records: [{ ...record, recordedAt: '2026-02-31T00:00:00.000Z' }] },
  ]) {
    const out = await invoke(makeHandler({env, fetcher: seen.fetcher, readReplay: async () => typeof reply === 'string' ? reply : JSON.stringify(reply)}));
    assert.deepEqual([out.code, out.payload], [429, { code: 'MODEL_BUDGET_EXHAUSTED' }]);
  }
  assert.ok(seen.calls.every(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL));
});

test('invalid evidence and methods reach neither storage, model, nor replay', async () => {
  const seen = localTransport(() => redis(1));
  let replayReads = 0;
  const handler = makeHandler({env, fetcher: seen.fetcher, readReplay: async () => { replayReads++; }});
  const get = await invoke(handler, {method: 'GET'});
  assert.deepEqual([get.code, get.headers.Allow], [405, 'POST']);
  for (const options of [
    {headers: {'content-type': 'application/jsonx'}}, {raw: '{'}, {raw: `${' '.repeat(48_000)}{}`},
    {raw: { ...body, expectedAnswer: 'forbidden' }}, {raw: { initial: null, observations: [] }},
  ]) assert.equal((await invoke(handler, options)).code, 400);
  assert.equal(replayReads, 0);
  assert.deepEqual(seen.calls, []);
});
