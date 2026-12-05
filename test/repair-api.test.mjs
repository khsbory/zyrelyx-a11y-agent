import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler as makeHypothesize } from '../api/hypothesize.js';
import { makeHandler as makeRepair } from '../api/repair.js';
import { makeRepairProvider } from '../agent/repair-transport.mjs';

const env = {
  VERCEL: '1', FIXPROOF_MODEL_API_KEY: 'test-model-token', FIXPROOF_MODEL_ID: 'test-model',
  FIXPROOF_BUDGET_REDIS_URL: 'https://redis.example/', FIXPROOF_BUDGET_REDIS_TOKEN: 'test-redis-token',
};
const body = { kind: 'form', evidence: {
  nodes: [{ selector: '#field', role: 'textbox', name: '', invalid: true }, { selector: '#label', text: 'Email address' },
    { selector: '#error', text: 'Enter an email address' }, { selector: '#form', tag: 'form' }],
  findings: [{ check: 'field-name', target: '#field' }],
}, task: 'Complete the form using the keyboard.' };
const op = (op, target, related = null, value = null) => ({ op, target, related, value });
const named = { operations: [op('setAccessibleName', '#field', null, 'Email address')] };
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

test('repair exposes an unverified operation proposal and the Redis reservation receipt', async () => {
  const seen = transport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 38, 39, 1, 2]) : model(named));
  const response = await invoke(makeRepair({ ...config, fetcher: seen.fetcher }), { raw: JSON.stringify(body) });
  assert.equal(response.code, 200);
  assert.deepEqual(response.payload, { mode: 'LIVE_REPAIR_PROPOSAL', proposal: named, verified: false,
    budget: [{ globalBefore: 38, globalAfter: 39, ipBefore: 1, ipAfter: 2 }] });
  assert.equal(response.headers['Cache-Control'], 'no-store');
  const [budget, provider] = seen.calls;
  assert.equal(seen.calls.length, 2);
  assert.equal(budget.url, env.FIXPROOF_BUDGET_REDIS_URL);
  assert.deepEqual([budget.data[0], ...budget.data.slice(2, 3), ...budget.data.slice(5, 7)], ['EVAL', 2, 60, 5]);
  assert.doesNotMatch(budget.options.body + provider.options.body + JSON.stringify(response.payload), /192\.0\.2\.1|test-redis-token/);
  const { type, json_schema: { name, strict, schema } } = provider.data.response_format;
  assert.deepEqual([type, name, strict, schema.required, schema.additionalProperties], ['json_schema', 'fixproof_repair', true, ['operations'], false]);
  const item = schema.properties.operations.items;
  assert.deepEqual(item.required, ['op', 'target', 'related', 'value']);
  assert.equal(item.additionalProperties, false);
  assert.deepEqual(item.properties.op.enum, ['setAccessibleName', 'linkLabel', 'markInvalidAndDescribe',
    'focusFirstInvalidOnSubmit', 'setExpanded', 'setPressed', 'makeLiveRegion', 'dialogize', 'makeKeyboardOperable']);
  assert.deepEqual(item.properties.target.enum, body.evidence.nodes.map(node => node.selector));
  assert.deepEqual(JSON.parse(provider.data.messages[1].content), body);
});

test('repair sends typed verifier feedback as data in exactly one charged dispatch', async () => {
  const feedback = { reason: 'CHECKS_REMAIN', remaining: [{ check: 'field-name', target: '#field' }] };
  const raw = { ...body, feedback };
  const seen = transport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 11, 12, 2, 3]) : model(named));
  const response = await invoke(makeRepair({ ...config, fetcher: seen.fetcher }), { raw: JSON.stringify(raw) });
  assert.equal(response.code, 200);
  assert.deepEqual(response.payload, { mode: 'LIVE_REPAIR_PROPOSAL', proposal: named, verified: false,
    budget: [{ globalBefore: 11, globalAfter: 12, ipBefore: 2, ipAfter: 3 }] });
  assert.equal(seen.calls.length, 2);
  assert.equal(seen.calls[0].url, env.FIXPROOF_BUDGET_REDIS_URL);
  const [system, user] = seen.calls[1].data.messages;
  assert.equal(user.role, 'user');
  assert.deepEqual(JSON.parse(user.content), raw);
  assert.equal(system.role, 'system');
  assert.match(system.content, /address the prior failure.*existing allowed operations/i);
  assert.doesNotMatch(system.content, /CHECKS_REMAIN/);
});

test('repair enforces feedback bounds and exact grounded pair shapes before reserving', async () => {
  const seen = transport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 0, 1, 0, 1]) : model(named));
  const handler = makeRepair({ ...config, fetcher: seen.fetcher });
  const reason = 'TASK_NOT_RECOVERED';
  const remaining = Array.from({ length: 12 }, (_, i) => ({ check: `check-${i}`, target: '#field' }));
  for (const feedback of [
    null, [], {}, { reason }, { reason, remaining, extra: false }, { reason, remaining: 'none' },
    ...['', 'x'.repeat(129), 'A'.repeat(65), 'TASK_NOT_RECOVERED\n', 'try this instead'].map(reason => ({ reason, remaining })),
    ...[[...remaining, remaining[0]], new Array(1), [{ ...remaining[0], extra: true }],
      [{ check: 'field-name', target: '#invented' }], [{ check: 'field-name', target: ' #field' }],
      [{ check: 'field-name', target: '#field ' }], [{ check: '', target: '#field' }],
      [{ check: 'check\n', target: '#field' }], [{ check: 'c'.repeat(97), target: '#field' }],
    ].map(remaining => ({ reason, remaining })),
  ]) {
    const out = await invoke(handler, { raw: { ...body, feedback } });
    assert.deepEqual([out.code, out.payload], [400, { code: 'BOUNDED_REPAIR_REQUEST_REQUIRED' }]);
  }
  const duplicate = `{"feedback":{"reason":"${reason}","r\\u0065ason":"${reason}","remaining":[]},${JSON.stringify(body).slice(1)}`;
  assert.equal((await invoke(handler, { raw: duplicate })).code, 400);
  assert.deepEqual(seen.calls, []);
  for (const rows of [[], remaining]) {
    const out = await invoke(handler, { raw: { ...body, feedback: { reason, remaining: rows } } });
    assert.equal(out.code, 200);
  }
});

test('malformed, oversized or legacy request evidence never dispatches', async () => {
  const seen = transport(() => { throw new Error('unexpected transport'); });
  const handler = makeRepair({ ...config, fetcher: seen.fetcher });
  const get = await invoke(handler, { method: 'GET' });
  assert.deepEqual([get.code, get.headers.Allow], [405, 'POST']);
  const badBodies = [
    null, [], '{', { ...body, rubric: 'extra' }, { ...body, kind: 'link' }, { ...body, candidates: ['none'] },
    ...[undefined, false, [], '', 'a'.repeat(1025)].map(task => ({ ...body, task })),
    ...['evidence', [], null, {}, { ...body.evidence, instructions: 'extra' },
      { ...body.evidence, findings: [{ check: 'field-name', target: '#unknown' }] },
      { ...body.evidence, findings: [{ check: 'field-name', target: '#field', extra: true }] },
      { ...body.evidence, findings: 'field-name' }, { ...body.evidence, findings: [{ check: '', target: '#field' }] },
      ...[[null], [{ text: 'without selector' }], [{ selector: '#field', text: { value: 'nested' } }],
        [{ selector: '#field' }, { selector: '#field' }], [{ selector: ' <script>' }], [{ selector: '#field\n' }],
        [{ selector: '#' + 'a'.repeat(512) }], [{ selector: '#field', nested: [[[[['too deep']]]]] }],
        [{ selector: '#field', score: Infinity }], [JSON.parse('{"selector":"#field","__proto__":{}}')],
        Array.from({ length: 65 }, (_, i) => ({ selector: `#n${i}` })),
        Array.from({ length: 13 }, (_, i) => ({ selector: `#n${i}`, text: '한'.repeat(400) })),
      ].map(nodes => ({ nodes, findings: [] }))].map(evidence => ({ ...body, evidence })),
    JSON.stringify(body).replace('"kind":"form"', '"kind":"generic","k\\u0069nd":"form"'),
    `${' '.repeat(16_000)}${JSON.stringify(body)}`,
  ];
  for (const raw of badBodies) {
    const out = await invoke(handler, { raw });
    assert.deepEqual([out.code, out.payload], [400, { code: 'BOUNDED_REPAIR_REQUEST_REQUIRED' }]);
  }
  assert.equal((await invoke(handler, { headers: { 'content-type': 'application/jsonx' } })).code, 400);
  assert.deepEqual(seen.calls, []);
});

test('invalid model outputs return only a safe error and the charged budget receipt', async () => {
  const label = op('linkLabel', '#field', '#label');
  const bad = [null, { recipe: 'none' }, { operations: null }, { ...named, verified: true },
    ...[
      new Array(17).fill(label), ['EXEC'], [op('EXEC', '#field')], [op('LinkLabel', '#field', '#label')],
      [op('linkLabel', '#field, #label', '#label')], [op('linkLabel', '#field', ' #label')],
      [op('linkLabel', '#field')], [{ ...label, value: 'alert(1)' }], [{ ...label, extra: true }],
      [{ op: 'linkLabel', target: '#field', related: '#label' }], [{ ...label, target: { selector: '#field' } }],
      [op('setAccessibleName', '#field', null, 'Email')], [op('setAccessibleName', '#field', null, body.task)],
      [op('setAccessibleName', '#field', null, '<script>alert(1)</script>')],
      [op('setAccessibleName', '#field', '#label', 'Enter an email address')], [op('setAccessibleName', '#field')],
      [op('makeLiveRegion', '#error', null, 'off')], [op('makeLiveRegion', '#error', null, true)],
      [op('dialogize', '#form', '#field', 'Email address')], [op('dialogize', '#form', '#new', '#label')],
      [op('setExpanded', '#field')], [op('setPressed', '#field')], [op('setPressed', '#field', '#label', 'true')],
      [op('focusFirstInvalidOnSubmit', '#form', '#field')],
      [label, op('EXEC', '#field')],
    ].map(operations => ({ operations })),
  ].map(value => JSON.stringify(value)).concat(
    '{"operations":[{"op":"EXEC","o\\u0070":"linkLabel","target":"#field","related":"#label","value":null}]}',
    '{"operations":[{"op":"EXEC"}],"operations":[]}', '{"operations":[]}' + ' '.repeat(8192));
  let content;
  const seen = transport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 4, 5, 0, 1]) :
    { ok: true, json: async () => ({ choices: [{ message: { content } }] }) });
  const handler = makeRepair({ ...config, fetcher: seen.fetcher });
  const raw = { ...body, kind: 'generic', task: { goal: body.task }, evidence: { ...body.evidence,
    nodes: [...body.evidence.nodes, { selector: '#malicious-example', text: '<script>alert(1)</script>' }] } };
  for (content of bad) {
    const out = await invoke(handler, { raw });
    assert.deepEqual([out.code, out.payload], [503, { code: 'MODEL_SCHEMA', budget: [{ globalBefore: 4, globalAfter: 5, ipBefore: 0, ipAfter: 1 }] }]);
  }
  assert.equal(seen.calls.length, bad.length * 2);
  content = '{\n  "operations": []\n}';
  const abstain = await invoke(handler, { raw });
  assert.deepEqual([abstain.code, abstain.payload.proposal, abstain.payload.verified], [200, { operations: [] }, false]);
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
      return model(c.data.response_format.json_schema.name === 'fixproof_repair' ? named : { hypotheses: [], steps: [] });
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

test('local provider preserves reserve ordering and emits receipts only for valid proposals and abstention', async () => {
  let allowed = false;
  let output = { operations: [op('dialogize', '#form', '#field', '#label')] };
  const events = [];
  const provider = makeRepairProvider({
    env: { ...env, FIXPROOF_DAILY_CALL_LIMIT: '9' },
    reserve: async cap => { events.push(['reserve', cap]); return allowed; },
    fetcher: async () => { events.push(['fetch']); return model(output); },
    onResponse: packet => events.push(['response', packet]),
  });
  await assert.rejects(provider({ ...body, candidates: ['none'] }), /BOUNDED_REPAIR_REQUEST_REQUIRED/);
  assert.deepEqual(events, []);
  const input = { ...body, kind: 'modal', task: { opener: '#field', container: '#form', title: '#label' } };
  await assert.rejects(provider(input), /MODEL_BUDGET_EXHAUSTED/);
  allowed = true;
  assert.deepEqual(await provider(input), output);
  output = { operations: [op('dialogize', '#form', '#field', '#invented')] };
  await assert.rejects(provider(input), /MODEL_SCHEMA/);
  output = { operations: [] };
  assert.deepEqual(await provider({ kind: 'generic', evidence: { nodes: [], findings: [] }, task: null }), output);
  const receipt = ['response', { status: 200, model: 'test-responded-model' }];
  assert.deepEqual(events, [['reserve', 9], ['reserve', 9], ['fetch'], receipt, ['reserve', 9], ['fetch'], ['reserve', 9], ['fetch'], receipt]);
});

test('allows the bounded non-naming operation arguments unchanged', async () => {
  const proposal = { operations: [op('linkLabel', '#field', '#label'), op('markInvalidAndDescribe', '#field', '#error'),
    op('focusFirstInvalidOnSubmit', '#form'), op('setExpanded', '#field', '#error'), op('setPressed', '#field', '#label'),
    op('makeLiveRegion', '#error', null, 'polite'), op('makeKeyboardOperable', '#field')] };
  const seen = transport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 0, 1, 0, 1]) : model(proposal));
  const response = await invoke(makeRepair({ ...config, fetcher: seen.fetcher }));
  assert.deepEqual([response.code, response.payload.proposal], [200, proposal]);
});

test('grounding preserves collector CSS paths and escapes exactly', async () => {
  const target = 'body > main:nth-of-type(1) > input:nth-of-type(1)';
  const related = '#\\31 ';
  const raw = { kind: 'generic', evidence: { nodes: [{ selector: target }, { selector: related, text: 'Observed label' }],
    findings: [{ check: 'field-name', target }] }, task: null };
  const proposal = { operations: [op('setAccessibleName', target, related)] };
  const seen = transport(c => c.url === env.FIXPROOF_BUDGET_REDIS_URL ? redis([1, 0, 1, 0, 1]) : model(proposal));
  const response = await invoke(makeRepair({ ...config, fetcher: seen.fetcher }), { raw });
  assert.deepEqual([response.code, response.payload.proposal], [200, proposal]);
});
