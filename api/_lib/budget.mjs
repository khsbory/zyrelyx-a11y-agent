import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

export const GLOBAL_LIMIT = 60;
const IP_LIMIT = 5;
const DAY_SECONDS = 86_400;
const redisPrefixes = ['FIXPROOF_BUDGET_REDIS', 'UPSTASH_REDIS_REST', 'KV_REST_API'];

// Check both caps before either debit. Use Redis time to reject stale or future
// UTC keys near midnight. Read and return the receipt inside the same script.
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
if client > total then error('inconsistent budget counters') end
local totalAfter = total + 1
local clientAfter = client + 1
redis.call('MSET', KEYS[1], totalAfter, KEYS[2], clientAfter)
redis.call('EXPIREAT', KEYS[1], start + 172800)
redis.call('EXPIREAT', KEYS[2], start + 172800)
return {1, total, totalAfter, client, clientAfter}`;

export function trustedIP(req, env) {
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

export function distributedGate({env, fetcher, ip, now}) {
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
    if (result === 0 || result === 2) throw new Error('MODEL_BUDGET_EXHAUSTED');
    if (Array.isArray(result) && result.length === 5 && result[0] === 1) {
      const [, globalBefore, globalAfter, ipBefore, ipAfter] = result;
      if (Number.isInteger(globalBefore) && Number.isInteger(ipBefore) && ipBefore >= 0 && globalBefore >= ipBefore &&
          globalAfter === globalBefore + 1 && globalAfter <= GLOBAL_LIMIT &&
          ipAfter === ipBefore + 1 && ipAfter <= IP_LIMIT) return { globalBefore, globalAfter, ipBefore, ipAfter };
    }
    throw new Error('MODEL_BUDGET_UNAVAILABLE');
  };
}
