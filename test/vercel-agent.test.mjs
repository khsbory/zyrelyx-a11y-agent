import {test} from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler } from '../api/hypothesize.js';
const body={initial:{'#field':{name:'',role:'textbox',visible:true}},observations:[]};
function responder(){return {setHeader(){},status(n){this.code=n;return this;},json(o){this.payload=o;return this;}};}
test('Vercel handler fails closed with no key or distributed budget and never returns secrets',async()=>{
 const transport=()=>assert.fail('no network without both layers');
 for(const [env,code] of [[{},'MODEL_KEY_REQUIRED'],[{FIXPROOF_MODEL_API_KEY:'do-not-print',FIXPROOF_MODEL_ID:'test',FIXPROOF_DAILY_CALL_LIMIT:'1'},'MODEL_DISTRIBUTED_BUDGET_REQUIRED']]){
  const out=responder();
  await makeHandler({env,fetcher:transport})({method:'POST',headers:{'content-type':'application/json'},body},out);
  assert.equal(out.code,503); assert.deepEqual(out.payload,{code}); assert.doesNotMatch(JSON.stringify(out.payload),/do-not-print/);
 }
});
test('Vercel handler charges an atomic daily slot before model and returns hypotheses only',async()=>{
 const env={FIXPROOF_MODEL_API_KEY:'dummy-test-only',FIXPROOF_MODEL_ID:'test-model',FIXPROOF_DAILY_CALL_LIMIT:'2',FIXPROOF_BUDGET_REDIS_URL:'https://budget.example/',FIXPROOF_BUDGET_REDIS_TOKEN:'dummy-gate-only',FIXPROOF_AGENT_CALLER_TOKEN:'x'.repeat(32)};
 const order=[];
 const fetcher=async(url,req)=>{
  const data=JSON.parse(req.body);
  if(new URL(url).hostname==='budget.example'){
   order.push('budget'); assert.equal(data[0],'EVAL'); assert.equal(data.at(-2),'2'); return {ok:true,json:async()=>({result:1})};
  }
  order.push('model');
  assert.doesNotMatch(data.messages[1].content,/expectedAnswer/);
  return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({hypotheses:[{check:'field-name',target:'#field',severity:4,evidenceId:'S1',quote:'"name":""'}],steps:[]})}}]})};
 };
 const out=responder();
 const handler=makeHandler({env,fetcher});
 const denied=responder();
 await handler({method:'POST',headers:{'content-type':'application/json'},body},denied);
 assert.equal(denied.code,401); assert.deepEqual(order,[]);
 await handler({method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${env.FIXPROOF_AGENT_CALLER_TOKEN}`},body},out);
 assert.deepEqual(order,['budget','model']); assert.equal(out.code,200);
 assert.equal(out.payload.verified,false); assert.equal(out.payload.hypotheses[0].check,'field-name'); assert.equal(out.payload.mode,'LIVE_HYPOTHESES_ONLY');
});
