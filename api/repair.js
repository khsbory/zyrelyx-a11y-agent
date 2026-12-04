import { makeRepairProvider, parseRepairRequest } from '../agent/repair-transport.mjs';
import { distributedGate, GLOBAL_LIMIT, trustedIP } from './_lib/budget.mjs';

const PUBLIC_FAILURES = new Set([
  'MODEL_KEY_REQUIRED', 'MODEL_ID_REQUIRED', 'MODEL_ENDPOINT_DENIED', 'MODEL_TRUSTED_IP_REQUIRED',
  'MODEL_BUDGET_GATE_REQUIRED', 'MODEL_DISTRIBUTED_BUDGET_REQUIRED', 'MODEL_BUDGET_UNAVAILABLE',
  'MODEL_BUDGET_EXHAUSTED', 'MODEL_TIMEOUT', 'MODEL_TRANSPORT', 'MODEL_RATE_LIMIT', 'MODEL_HTTP_ERROR', 'MODEL_SCHEMA',
]);

export function makeHandler({env = process.env, fetcher = globalThis.fetch, now = Date.now} = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ code: 'METHOD_NOT_ALLOWED' });
    }
    let body;
    try {
      const type = req.headers?.['content-type'];
      if (typeof type !== 'string' || !/^application\/json(?:\s*;|$)/i.test(type)) throw new Error();
      body = parseRepairRequest(req.body);
    } catch { return res.status(400).json({ code: 'BOUNDED_REPAIR_REQUEST_REQUIRED' }); }
    const ip = trustedIP(req, env);
    if (!ip) return res.status(503).json({ code: 'MODEL_TRUSTED_IP_REQUIRED' });
    const budget = [];
    let proposal;
    try {
      if (!env.FIXPROOF_MODEL_API_KEY?.trim()) throw new Error('MODEL_KEY_REQUIRED');
      const reserveAttempt = distributedGate({env, fetcher, ip, now});
      const reserve = async () => { budget.push(await reserveAttempt()); return true; };
      const provider = makeRepairProvider({env: { ...env, FIXPROOF_DAILY_CALL_LIMIT: String(GLOBAL_LIMIT) }, reserve, fetcher});
      proposal = await provider(body);
    } catch (error) {
      const code = PUBLIC_FAILURES.has(error?.message) ? error.message : 'MODEL_UNAVAILABLE';
      return res.status(code === 'MODEL_BUDGET_EXHAUSTED' ? 429 : 503).json(budget.length ? { code, budget } : { code });
    }
    return res.status(200).json({ mode: 'LIVE_REPAIR_PROPOSAL', proposal, verified: false, budget });
  };
}
export default makeHandler();
