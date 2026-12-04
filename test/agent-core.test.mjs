import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEvidence, mockProvider, runAgent, openAIProvider } from '../agent/core.mjs';
const staticFixture={initial:{'#user':{name:'',role:'textbox',visible:true},'#save':{name:'Save',role:'button',visible:true}},observations:[],findings:[{check:'private-answer',target:'#secret'}]};
const rubric='1 blocked; 2 moderate; 3 minor; 4 advisory';
test('model gets only evidence, and a claim without independent corroboration is not a detection',async()=>{
 const evidence=getEvidence(staticFixture);
 assert.doesNotMatch(JSON.stringify(evidence),/private-answer|#secret/);
 const seen=[];
 const result=await runAgent({raw:staticFixture,rubric,provider:mockProvider,reprobe:async({hypotheses})=>{seen.push(...hypotheses);return []}});
 assert.equal(seen[0]?.check,'field-name'); assert.equal(result.confirmed.length,0); assert.equal(result.unconfirmed.length,1);
 const yes=await runAgent({raw:staticFixture,rubric,provider:mockProvider,reprobe:async()=>[{check:'field-name',target:'#user'}]});
 assert.equal(yes.confirmed[0].target,'#user'); assert.equal(yes.confirmed[0].verified,false);
});
test('live falls closed without a key and uses a strict structured response via injected transport',async()=>{
 assert.throws(()=>openAIProvider({env:{}}),/MODEL_KEY_REQUIRED/);
 let request;
 const env={FIXPROOF_MODEL_API_KEY:'test-not-a-real-key',FIXPROOF_MODEL_ID:'test-model',FIXPROOF_DAILY_CALL_LIMIT:'2'};
 const adapter=openAIProvider({env,reserve:async()=>true,fetcher:async (url,options)=>{
   request=JSON.parse(options.body);return {ok:true,json:async()=>({choices:[{message:{content:'{"hypotheses":[],"steps":[]}'}}]})};
 }});
 const r=await adapter({evidence:getEvidence(staticFixture),rubric});
 assert.equal(request.response_format.json_schema.strict,true); assert.equal(request.model,'test-model');
 assert.deepEqual(JSON.parse(r),{hypotheses:[],steps:[]});
 const denied=openAIProvider({env,reserve:async()=>false,fetcher:()=>assert.fail('budget must be reserved before network')});
 await assert.rejects(denied({evidence:getEvidence(staticFixture),rubric}),/MODEL_BUDGET_EXHAUSTED/);
});
