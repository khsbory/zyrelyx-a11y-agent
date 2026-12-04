import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { openAIProvider, runAgent } from '../agent/core.mjs';

const reserveLua="local n=tonumber(redis.call('GET',KEYS[1]) or '0'); if n>=tonumber(ARGV[1]) then return 0 end; n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],tonumber(ARGV[2])) end; return 1";
function distributedGate(env,fetcher) {
  const raw=env.FIXPROOF_BUDGET_REDIS_URL;
  const token=env.FIXPROOF_BUDGET_REDIS_TOKEN;
  if(!raw||!token)throw new Error('MODEL_DISTRIBUTED_BUDGET_REQUIRED');
  const url=new URL(raw);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw new Error('MODEL_DISTRIBUTED_BUDGET_REQUIRED');
  return async cap=>{
    const day=new Date().toISOString().slice(0,10);
    try {
      const response=await fetcher(url.href,{method:'POST',redirect:'error',signal:AbortSignal.timeout(3000),headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify(['EVAL',reserveLua,'1',`fixproof:model:utc:${day}`,String(cap),'172800'])});
      return response.ok && (await response.json()).result===1;
    } catch {return false;}
  };
}
export function makeHandler({env=process.env,fetcher=globalThis.fetch}={}) {
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(req.method!=='POST') {res.setHeader('Allow','POST');return res.status(405).json({code:'METHOD_NOT_ALLOWED'});}
    if(!env.FIXPROOF_MODEL_API_KEY)return res.status(503).json({code:'MODEL_KEY_REQUIRED'});
    let provider;
    try {provider=openAIProvider({env,fetcher,reserve:distributedGate(env,fetcher)});}
    catch(e){const code=/^MODEL_[A-Z_]+$/.test(e.message)?e.message:'MODEL_CONFIG_INVALID';return res.status(503).json({code});}
    const caller=env.FIXPROOF_AGENT_CALLER_TOKEN;
    if(typeof caller!=='string'||caller.length<32)return res.status(503).json({code:'MODEL_CALLER_GATE_REQUIRED'});
    const actual=Buffer.from(String(req.headers?.authorization??''));
    const expected=Buffer.from(`Bearer ${caller}`);
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return res.status(401).json({code:'MODEL_CALLER_UNAUTHORIZED'});
    let body;
    try {
      if(!String(req.headers?.['content-type']??'').toLowerCase().startsWith('application/json'))throw new Error();
      body=typeof req.body==='string'?JSON.parse(req.body):req.body;
      if(!body||Array.isArray(body)||Object.keys(body).sort().join()!=='initial,observations'||
        !body.initial||typeof body.initial!=='object'||Array.isArray(body.initial)||!Array.isArray(body.observations)||Buffer.byteLength(JSON.stringify(body))>48_000)throw new Error();
    } catch {return res.status(400).json({code:'BOUNDED_EVIDENCE_REQUIRED'});}
    try {
      const rubric=await readFile(new URL('../RUBRIC.md',import.meta.url),'utf8');
      // This function does not own a trusted browser; it must never confirm a finding or repair.
      const output=await runAgent({raw:body,rubric,provider,reprobe:async()=>[]});
      if(output.status!=='ok')return res.status(503).json({code:output.errors.at(-1)??'MODEL_UNAVAILABLE'});
      return res.status(200).json({mode:'LIVE_HYPOTHESES_ONLY',hypotheses:output.hypotheses,steps:output.steps,verified:false});
    } catch {return res.status(400).json({code:'EVIDENCE_REJECTED_OR_UNAVAILABLE'});}
  };
}
export default makeHandler();
