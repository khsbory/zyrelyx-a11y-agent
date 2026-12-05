import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { openAIProvider, runAgent } from '../agent/core.mjs';
import { distributedGate, GLOBAL_LIMIT, trustedIP } from './_lib/budget.mjs';

const readRubric = () => readFile(new URL('../RUBRIC.md', import.meta.url), 'utf8');
const readBundledReplay = () => readFile(new URL('./_data/hypothesis-replay.v1.json', import.meta.url), 'utf8');

function readEvidence(req) {
  const type = req.headers?.['content-type'];
  if (typeof type !== 'string' || !/^application\/json(?:\s*;|$)/i.test(type)) throw new Error();
  if (typeof req.body === 'string' && Buffer.byteLength(req.body) > 48_000) throw new Error();
  const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).length !== 2 ||
      !Object.hasOwn(body, 'initial') || !Object.hasOwn(body, 'observations') ||
      !body.initial || typeof body.initial !== 'object' || Array.isArray(body.initial) || !Array.isArray(body.observations) ||
      Buffer.byteLength(JSON.stringify(body)) > 48_000) throw new Error();
  return body;
}

const appError = code => typeof code === 'string' && /^MODEL_[A-Z_]+$/.test(code);
const publicOutput = (mode, {hypotheses, steps}) => ({ mode, hypotheses, steps, verified: false });

async function replay({raw, rubric, readReplay, maxAttempts}) {
  try {
    const text = await readReplay();
    if (typeof text !== 'string' || Buffer.byteLength(text) > 1_000_000) return null;
    const archive = JSON.parse(text);
    if (archive?.version !== 1 || !Array.isArray(archive.records) || archive.records.length > 200) return null;
    let record;
    const result = await runAgent({raw, rubric, maxAttempts, reprobe: async () => [], provider: async ({evidence}) => {
      const digest = createHash('sha256').update(JSON.stringify([evidence, rubric])).digest('hex');
      const matches = archive.records.filter(row => row?.requestSha256 === digest);
      if (matches.length !== 1) throw new Error('MODEL_REPLAY_MISS');
      [record] = matches;
      if (record.source !== 'LIVE_HYPOTHESES_ONLY' || typeof record.model !== 'string' ||
          !/^[A-Za-z0-9_.:/-]{1,150}$/.test(record.model) || typeof record.recordedAt !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(record.recordedAt) ||
          new Date(record.recordedAt).toISOString() !== record.recordedAt) throw new Error('MODEL_REPLAY_INVALID');
      return JSON.stringify(record.output);
    }});
    if (result.status !== 'ok' || result.rejectedHypotheses || result.rejectedSteps) return null;
    return { ...publicOutput('REPLAY', result), replay: { model: record.model, recordedAt: record.recordedAt } };
  } catch { return null; }
}

export function makeHandler({env = process.env, fetcher = globalThis.fetch, now = Date.now, readReplay = readBundledReplay} = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ code: 'METHOD_NOT_ALLOWED' });
    }
    const guided = req.headers?.['x-fixproof-guided'];
    if (guided !== undefined && guided !== '1') return res.status(400).json({ code: 'INVALID_GUIDED_HEADER' });
    const maxAttempts = guided === '1' ? 1 : undefined;
    let raw;
    try { raw = readEvidence(req); }
    catch { return res.status(400).json({ code: 'BOUNDED_EVIDENCE_REQUIRED' }); }
    const ip = trustedIP(req, env);
    if (!ip) return res.status(503).json({ code: 'MODEL_TRUSTED_IP_REQUIRED' });
    let rubric;
    try { rubric = await readRubric(); }
    catch { return res.status(503).json({ code: 'MODEL_RUBRIC_UNAVAILABLE' }); }
    const unavailable = async code => {
      const recorded = await replay({raw, rubric, readReplay, maxAttempts});
      if (recorded) return res.status(200).json(recorded);
      return res.status(code === 'MODEL_BUDGET_EXHAUSTED' ? 429 : 503).json({ code });
    };
    let provider;
    const budget = [];
    try {
      if (!env.FIXPROOF_MODEL_API_KEY?.trim()) throw new Error('MODEL_KEY_REQUIRED');
      const reserveAttempt = distributedGate({env, fetcher, ip, now});
      const reserve = async () => { budget.push(await reserveAttempt()); return true; };
      provider = openAIProvider({ env: { ...env, FIXPROOF_DAILY_CALL_LIMIT: String(GLOBAL_LIMIT) }, fetcher, reserve });
    } catch (err) {
      return unavailable(appError(err?.message) ? err.message : 'MODEL_CONFIG_INVALID');
    }
    // There is no trusted browser on the server, so never confirm a finding or repair.
    let output;
    try { output = await runAgent({ raw, rubric, provider, maxAttempts, reprobe: async () => [] }); }
    catch { return res.status(400).json({ code: 'EVIDENCE_REJECTED_OR_UNAVAILABLE' }); }
    if (output.status !== 'ok') {
      const lastError = output.errors.at(-1);
      return unavailable(appError(lastError) ? lastError : 'MODEL_UNAVAILABLE');
    }
    return res.status(200).json({ ...publicOutput('LIVE_HYPOTHESES_ONLY', output), budget });
  };
}
export default makeHandler();
