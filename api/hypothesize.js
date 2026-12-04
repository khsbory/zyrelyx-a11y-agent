import { readFile } from 'node:fs/promises';
import { createHash, createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { openAIProvider, runAgent } from '../agent/core.mjs';

const GLOBAL_LIMIT = 60;
const IP_LIMIT = 5;
const DAY_SECONDS = 86_400;
const redisPrefixes = ['FIXPROOF_BUDGET_REDIS', 'UPSTASH_REDIS_REST', 'KV_REST_API'];
const readRubric = () => readFile(new URL('../RUBRIC.md', import.meta.url), 'utf8');
const readBundledReplay = () => readFile(new URL('./_data/hypothesis-replay.v1.json', import.meta.url), 'utf8');

// Both checks precede either debit. Consult Redis time to reject stale or future
// UTC keys near midnight. Expiry is for cleanup, not for choosing the day.
const reserveLua = `
local time = redis.call('TIME')
local start = tonumber(ARGV[3])
local now = tonumber(time[1])
if now < start or now >= start + 86400 then return 3 end
local function counter(key)
  local value = redis.call('GET', key)
  if value == false then return 0 end
  if not string.match(value, '^%d+$') then error('invalid budget counter') end
  return tonumber(value)
end
local total = counter(KEYS[1])
local client = counter(KEYS[2])
if total >= tonumber(ARGV[1]) then return 0 end
if client >= tonumber(ARGV[2]) then return 2 end
redis.call('MSET', KEYS[1], total + 1, KEYS[2], client + 1)
redis.call('EXPIREAT', KEYS[1], start + 172800)
redis.call('EXPIREAT', KEYS[2], start + 172800)
return 1`;

function trustedIP(req, env) {
  // Never trust generic proxy headers or the socket peer; the latter is Vercel's proxy.
  if (env.VERCEL !== '1' || env.VERCEL_ENV === 'development') return null;
  const ip = req.headers?.['x-vercel-forwarded-for'];
  if (typeof ip !== 'string' || ip.includes('%')) return null;
  const family = isIP(ip);
  if (family === 4) return ip;
  if (family !== 6) return null;
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(canonical);
  if (!mapped) return canonical;
  const [, hi, lo] = mapped.map(hex => Number.parseInt(hex, 16));
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

function distributedGate({env, fetcher, ip, now}) {
  const prefix = redisPrefixes.find(p => env[`${p}_URL`] || env[`${p}_TOKEN`]);
  const raw = env[`${prefix}_URL`];
  const token = env[`${prefix}_TOKEN`];
  const ipSecret = env.FIXPROOF_BUDGET_IP_SECRET ?? token;
  let url;
  try { url = new URL(raw); } catch { /* handled below */ }
  if (!prefix || !url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token) ||
      typeof ipSecret !== 'string' || !ipSecret.trim()) throw new Error('MODEL_DISTRIBUTED_BUDGET_REQUIRED');
  return async () => {
    let result;
    try {
      const start = Math.floor(now() / 1000 / DAY_SECONDS) * DAY_SECONDS;
      const day = new Date(start * 1000).toISOString().slice(0, 10);
      const key = `fixproof:model:utc:${day}`;
      const digest = createHmac('sha256', ipSecret).update(`fixproof:ip:${day}:${ip}`).digest('hex');
      const response = await fetcher(url.href, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(['EVAL', reserveLua, 2, key, `${key}:ip:${digest}`, GLOBAL_LIMIT, IP_LIMIT, start]),
      });
      if (!response.ok) throw new Error();
      const packet = await response.json();
      if (!packet || Object.keys(packet).length !== 1 || !Object.hasOwn(packet, 'result')) throw new Error();
      result = packet.result;
    } catch { throw new Error('MODEL_BUDGET_UNAVAILABLE'); }
    if (result === 1) return true;
    if (result === 0 || result === 2) throw new Error('MODEL_BUDGET_EXHAUSTED');
    throw new Error('MODEL_BUDGET_UNAVAILABLE');
  };
}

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

async function replay({raw, rubric, readReplay}) {
  try {
    const text = await readReplay();
    if (typeof text !== 'string' || Buffer.byteLength(text) > 1_000_000) return null;
    const archive = JSON.parse(text);
    if (archive?.version !== 1 || !Array.isArray(archive.records) || archive.records.length > 200) return null;
    let record;
    const result = await runAgent({raw, rubric, reprobe: async () => [], provider: async ({evidence}) => {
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
    let raw;
    try { raw = readEvidence(req); }
    catch { return res.status(400).json({ code: 'BOUNDED_EVIDENCE_REQUIRED' }); }
    const ip = trustedIP(req, env);
    if (!ip) return res.status(503).json({ code: 'MODEL_TRUSTED_IP_REQUIRED' });
    let rubric;
    try { rubric = await readRubric(); }
    catch { return res.status(503).json({ code: 'MODEL_RUBRIC_UNAVAILABLE' }); }
    const unavailable = async code => {
      const recorded = await replay({raw, rubric, readReplay});
      if (recorded) return res.status(200).json(recorded);
      return res.status(code === 'MODEL_BUDGET_EXHAUSTED' ? 429 : 503).json({ code });
    };
    let provider;
    try {
      if (!env.FIXPROOF_MODEL_API_KEY?.trim()) throw new Error('MODEL_KEY_REQUIRED');
      const reserve = distributedGate({env, fetcher, ip, now});
      provider = openAIProvider({ env: { ...env, FIXPROOF_DAILY_CALL_LIMIT: String(GLOBAL_LIMIT) }, fetcher, reserve });
    } catch (err) {
      return unavailable(appError(err?.message) ? err.message : 'MODEL_CONFIG_INVALID');
    }
    // There is no trusted browser on the server, so never confirm a finding or repair.
    let output;
    try { output = await runAgent({ raw, rubric, provider, reprobe: async () => [] }); }
    catch { return res.status(400).json({ code: 'EVIDENCE_REJECTED_OR_UNAVAILABLE' }); }
    if (output.status !== 'ok') {
      const lastError = output.errors.at(-1);
      return unavailable(appError(lastError) ? lastError : 'MODEL_UNAVAILABLE');
    }
    return res.status(200).json(publicOutput('LIVE_HYPOTHESES_ONLY', output));
  };
}
export default makeHandler();
