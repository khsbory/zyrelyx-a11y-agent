import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler as makeHypothesize } from '../api/hypothesize.js';
import { makeHandler as makeRepair } from '../api/repair.js';
import { makeRepairProvider } from '../agent/repair-transport.mjs';

const env = {
  VERCEL: '1', FIXPROOF_MODEL_API_KEY: 'test-model-token', FIXPROOF_MODEL_ID: 'test-model',
  FIXPROOF_BUDGET_REDIS_URL: 'https://redis.example/', FIXPROOF_BUDGET_REDIS_TOKEN: 'test-redis-token',
};
const formRecipe = 'form-name-validation';
const modalRecipe = 'modal-name-focus';
const body = { kind: 'form', candidates: [formRecipe, 'none'], evidence: { before: { name: '', invalid: true }, trace: ['Tab', 'Enter'] } };
const config = { env, now: () => Date.parse('2026-01-01') };

const redis = result => ({ ok: true, json: async () => ({ result }) });
const model = (output, status = 200) => ({ ok: true, status, json: async () => ({ model: 'test-responded-model', choices: [{ message: { content: JSON.stringify(output) } }] }) });
function transport(respond) {
  const calls = [];
  return { calls, fetcher: async (url, options) => {
    const call = { url, options, data: JSON.parse(options.body) };
    calls.push(call);
    return respond(call);
  } };
}
async function invoke(handler, { raw = body, method = 'POST', headers = {} } = {}) {

  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.code = n; return this; }, json(o) { this.payload = o; return this; } };
  await handler({ method, headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': '192.0.2.1', ...headers }, body: raw }, res);
  return res;
}

test('repair exposes an unverified exact recipe and the Redis reservation receipt', async () => {
  const seen = transport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 38, 39, 1, 2]) : model({ recipe: formRecipe }));
  const response = await invoke(makeRepair({ ...config, fetcher: seen.fetcher }), { raw: JSON.stringify(body) });
  assert.equal(response.code, 200);
  assert.deepEqual(response.payload, { mode: 'LIVE_REPAIR_PROPOSAL', proposal: { recipe: formRecipe }, verified: false,
    budget: [{ globalBefore: 38, globalAfter: 39, ipBefore: 1, ipAfter: 2 }] });
  assert.equal(response.headers['Cache-Control'], 'no-store');
  const [budget, provider] = seen.calls;
  assert.equal(seen.calls.length, 2);
  assert.equal(budget.url, env.FIXPROOF_BUDGET_REDIS_URL);
  assert.deepEqual([budget.data[0], ...budget.data.slice(2, 3), ...budget.data.slice(5, 7)], ['EVAL', 2, 60, 5]);
  assert.doesNotMatch(budget.options.body + provider.options.body + JSON.stringify(response.payload), /192\.0\.2\.1|test-redis-token/);
  assert.deepEqual(provider.data.response_format, { type: 'json_schema', json_schema: { name: 'fixproof_repair', strict: true,
    schema: { type: 'object', additionalProperties: false, required: ['recipe'], properties: { recipe: { type: 'string', enum: [formRecipe, 'none'] } } } } });
  assert.deepEqual(JSON.parse(provider.data.messages[1].content), body);
});

test('invalid methods, candidates and evidence never dispatch', async () => {
  const seen = transport(() => { throw new Error('unexpected transport'); });
  const handler = makeRepair({ ...config, fetcher: seen.fetcher });
  const get = await invoke(handler, { method: 'GET' });
  assert.deepEqual([get.code, get.headers.Allow], [405, 'POST']);
  const badBodies = [
    null, [], '{', { ...body, rubric: 'extra' }, { ...body, kind: 'link' },
    ...[[], [modalRecipe], ['none', 'none'], [formRecipe, '<script>'], [' form-name-validation'], [null], 'none'].map(candidates => ({ ...body, candidates })),
    ...['evidence', [], null, { nested: [[[[['too deep']]]]] }, { many: Array(33).fill(true) },
      { huge: Array(13).fill('한'.repeat(400)) }, { huge: 'a'.repeat(1025) }, { number: Infinity },
      JSON.parse('{"__proto__":{}}')].map(evidence => ({ ...body, evidence })),
    `${' '.repeat(16_000)}${JSON.stringify(body)}`,
  ];
  for (const raw of badBodies) {
    const out = await invoke(handler, { raw });
    assert.deepEqual([out.code, out.payload], [400, { code: 'BOUNDED_REPAIR_REQUEST_REQUIRED' }]);
  }
  assert.equal((await invoke(handler, { headers: { 'content-type': 'application/jsonx' } })).code, 400);
  assert.deepEqual(seen.calls, []);
});

test('a provider cannot widen its offered identifiers or return extra fields', async () => {
  const bad = [{ recipe: formRecipe }, { recipe: modalRecipe }, { recipe: 'none', verified: true }, { recipe: 'alert(1)' }, { recipe: {} }, null]
    .map(value => JSON.stringify(value)).concat('{"recipe":"modal-name-focus","recipe":"none"}');
  let content;
  const seen = transport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 4, 5, 0, 1]) :
    { ok: true, json: async () => ({ choices: [{ message: { content } }] }) });
  const handler = makeRepair({ ...config, fetcher: seen.fetcher });
  const raw = { ...body, kind: 'modal', candidates: ['none'] };
  for (content of bad) {
    const out = await invoke(handler, { raw });
    assert.deepEqual([out.code, out.payload], [503, { code: 'MODEL_SCHEMA', budget: [{ globalBefore: 4, globalAfter: 5, ipBefore: 0, ipAfter: 1 }] }]);
  }
  content = '{\n  "recipe": "none"\n}';
  const abstain = await invoke(handler, { raw });
  assert.deepEqual([abstain.code, abstain.payload.proposal], [200, { recipe: 'none' }]);
});

test('repair fails closed without trusted IP, model config, or an exact reservation result', async () => {
  let storageResult = 1;
  const seen = transport(c => {
    assert.equal(c.url, env.FIXPROOF_BUDGET_REDIS_URL);
    return redis(storageResult);
  });
  const handler = makeRepair({ ...config, fetcher: seen.fetcher });
  const untrusted = await invoke(handler, { headers: { 'x-vercel-forwarded-for': null, 'x-forwarded-for': '192.0.2.1' } });
  assert.deepEqual([untrusted.code, untrusted.payload], [503, { code: 'MODEL_TRUSTED_IP_REQUIRED' }]);
  const unconfigured = await invoke(makeRepair({ ...config, env: { ...env, FIXPROOF_MODEL_ID: '' }, fetcher: seen.fetcher }));
  assert.deepEqual([unconfigured.code, unconfigured.payload], [503, { code: 'MODEL_ID_REQUIRED' }]);
  assert.deepEqual(seen.calls, []);
  for (const [result, status, code] of [[1, 503, 'MODEL_BUDGET_UNAVAILABLE'], [3, 503, 'MODEL_BUDGET_UNAVAILABLE'], [2, 429, 'MODEL_BUDGET_EXHAUSTED']]) {
    storageResult = result;
    const out = await invoke(handler);
    assert.deepEqual([out.code, out.payload], [status, { code }]);
  }
  assert.equal(seen.calls.length, 3);
});

test('separate repair and hypothesize handlers share the same 60/5 UTC counters and Lua', async () => {
  const counters = new Map();
  let lua;
  let modelCalls = 0;
  const seen = transport(c => {
    if (c.url !== env.FIXPROOF_BUDGET_REDIS_URL) {
      modelCalls++;
      return model(c.data.response_format.json_schema.name === 'fixproof_repair' ? { recipe: formRecipe } : { hypotheses: [], steps: [] });
    }
    const [command, script, keyCount, global, ip, maxGlobal, maxIP, start] = c.data;
    lua ??= script;
    assert.deepEqual([command, script, keyCount, global, maxGlobal, maxIP, start], ['EVAL', lua, 2, 'fixproof:model:utc:2026-01-01', 60, 5, Date.parse('2026-01-01') / 1000]);
    assert.match(ip, /^fixproof:model:utc:2026-01-01:ip:[a-f0-9]{64}$/);
    const total = counters.get(global) ?? 0;
    const client = counters.get(ip) ?? 0;
    if (total >= maxGlobal) return redis(0);
    if (client >= maxIP) return redis(2);
    counters.set(global, total + 1);
    counters.set(ip, client + 1);
    return redis([1, total, total + 1, client, client + 1]);
  });
  const options = { ...config, fetcher: seen.fetcher };
  const handlers = [makeRepair(options), makeHypothesize({ ...options, readReplay: async () => '' })];
  const send = (i, host) => invoke(handlers[i % 2], {
    raw: i % 2 ? { initial: { '#field': { role: 'textbox', name: '' } }, observations: [] } : body,
    headers: { 'x-vercel-forwarded-for': `192.0.2.${host}` },
  });
  const first = await Promise.all(Array.from({ length: 8 }, (_, i) => send(i, 1)));
  const second = await Promise.all(Array.from({ length: 60 }, (_, i) => send(i, 2 + Math.floor(i / 5))));
  assert.equal(first.filter(out => out.code === 429).length, 3);
  assert.equal(second.filter(out => out.code === 429).length, 5);
  assert.deepEqual(first.filter(out => out.code === 200).map(out => out.payload.budget[0].ipAfter).sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  const admitted = [...first, ...second].filter(out => out.code === 200);
  assert.deepEqual(new Set(admitted.map(out => out.payload.mode)), new Set(['LIVE_HYPOTHESES_ONLY', 'LIVE_REPAIR_PROPOSAL']));
  assert.deepEqual(admitted.map(out => out.payload.budget[0].globalAfter).sort((a, b) => a - b), Array.from({ length: 60 }, (_, i) => i + 1));
  assert.equal(modelCalls, 60);
});

test('local provider uses the supplied reservation and returns only an offered recipe', async () => {
  let allowed = false;
  const events = [];
  const provider = makeRepairProvider({
    env: { ...env, FIXPROOF_DAILY_CALL_LIMIT: '9' },
    reserve: async cap => { events.push(['reserve', cap]); return allowed; },
    fetcher: async () => { events.push(['fetch']); return model({ recipe: modalRecipe }); },
    onResponse: packet => events.push(['response', packet]),
  });
  await assert.rejects(provider({ ...body, candidates: [modalRecipe] }), /BOUNDED_REPAIR_REQUEST_REQUIRED/);
  assert.deepEqual(events, []);
  const input = { ...body, kind: 'modal', candidates: [modalRecipe] };
  await assert.rejects(provider(input), /MODEL_BUDGET_EXHAUSTED/);
  allowed = true;
  assert.deepEqual(await provider(input), { recipe: modalRecipe });
  assert.deepEqual(events, [['reserve', 9], ['reserve', 9], ['fetch'], ['response', { status: 200, model: 'test-responded-model' }]]);
});
