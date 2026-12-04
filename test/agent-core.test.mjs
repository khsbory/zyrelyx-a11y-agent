import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEvidence, mockProvider, runAgent, openAIProvider } from '../agent/core.mjs';
const staticFixture={initial:{'#user':{name:'',role:'textbox',visible:true},'#save':{name:'Save',role:'button',visible:true}},observations:[],findings:[{check:'private-answer',target:'#secret'}]};
const rubric='1 blocked; 2 moderate; 3 minor; 4 advisory';
test('CLI schema recovery keeps only grounded items from a malformed envelope after the paid retry',async()=>{
 const raw={...staticFixture,findings:[{check:'control-name',target:'#save'}]};
 let calls=0;
 const result=await runAgent({raw,rubric,schemaFallback:true,provider:async({evidence})=>{
   calls++;
   const id=evidence.find(r=>r.vector?.role==='textbox').id;
   const h={check:'field-name',target:'#user',severity:2,evidenceId:id,quote:'"name":""'};
   return calls===1?'broken JSON':JSON.stringify({hypotheses:[h,{...h,target:'#invented'}],steps:'wrong type'});
 },reprobe:async({hypotheses,steps})=>{
   assert.deepEqual(hypotheses.map(h=>h.target),['#user']);
   assert.deepEqual(steps,[]);
   return [{check:'field-name',target:'#user'}];
 }});
 assert.equal(calls,2);
 assert.equal(result.status,'ok');
 assert.equal(result.diagnosticMode,'schema-salvaged');
 assert.ok(result.errors.includes('MODEL_SCHEMA'));
 assert.deepEqual(result.confirmed.map(h=>h.target),['#user']);
});

test('CLI schema recovery honors a valid empty retry over candidates from a malformed envelope',async()=>{
 let calls=0;
 const raw={...staticFixture,findings:[{check:'field-name',target:'#user'}]};
 const result=await runAgent({raw,rubric,schemaFallback:true,provider:async({evidence})=>++calls===1?
   JSON.stringify({hypotheses:[{check:'field-name',target:'#user',severity:2,evidenceId:evidence.find(r=>r.vector?.role==='textbox').id,quote:'"name":""'}]}):
   '{"hypotheses":[],"steps":[]}',reprobe:async()=>assert.fail('valid empty retry must win')});
 assert.equal(calls,2);
 assert.equal(result.status,'ok');
 assert.equal(result.diagnosticMode,undefined);
 assert.deepEqual(result.confirmed,[]);
 assert.deepEqual(result.errors,['MODEL_SCHEMA']);
});

test('CLI schema recovery does not hide a retry blocked by the shared budget',async()=>{
 let calls=0;
 const raw={...staticFixture,findings:[{check:'field-name',target:'#user'}]};
 const result=await runAgent({raw,rubric,schemaFallback:true,provider:async()=>{
   if(++calls===1)return '{';
   throw new Error('MODEL_BUDGET_EXHAUSTED');
 },reprobe:async()=>assert.fail('retry was not dispatched')});
 assert.equal(result.status,'unavailable');
 assert.equal(result.diagnosticMode,undefined);
 assert.deepEqual(result.errors,['MODEL_SCHEMA','MODEL_BUDGET_EXHAUSTED']);
});

test('CLI schema recovery falls back to rules without crediting model detection or repair',async()=>{
 const raw={...staticFixture,findings:[{check:'field-name',target:'#user'}]};
 const result=await runAgent({raw,rubric,schemaFallback:true,provider:async()=>'{',reprobe:async()=>assert.fail('no admitted model action')});
 assert.equal(result.status,'ok');
 assert.equal(result.diagnosticMode,'rules-fallback');
 assert.deepEqual(result.errors,['MODEL_SCHEMA','MODEL_SCHEMA']);
 assert.deepEqual(result.hypotheses,[]);
 assert.deepEqual(result.confirmed,[{check:'field-name',target:'#user',observed:null,provenance:{source:'rules'},verified:false,taskRecovered:false}]);
 const strict=await runAgent({raw,rubric,provider:async()=>'{'});
 assert.equal(strict.status,'unavailable');
});
test('model gets only evidence, and a claim without independent corroboration is not a detection',async()=>{
 const evidence=getEvidence(staticFixture);
 assert.doesNotMatch(JSON.stringify(evidence),/private-answer|#secret/);
 const seen=[];
 const result=await runAgent({raw:staticFixture,rubric,provider:mockProvider,reprobe:async({hypotheses})=>{seen.push(...hypotheses);return []}});
 assert.equal(seen[0]?.check,'field-name'); assert.equal(result.confirmed.length,0); assert.equal(result.unconfirmed.length,1);
 const yes=await runAgent({raw:staticFixture,rubric,provider:mockProvider,reprobe:async()=>[{check:'field-name',target:'#user'}]});
 assert.equal(yes.confirmed[0].target,'#user'); assert.equal(yes.confirmed[0].verified,false);
});
test('provider sees and can cite a bounded collector candidate without treating it as confirmation',async()=>{
 const raw={...staticFixture,findings:[{check:'field-name',target:'#user',observed:{name:'',privatePayload:'not-for-provider'}}]};
 const result=await runAgent({raw,rubric,provider:async({evidence})=>{
   const candidate=evidence.find(row=>row.source==='rules');
   assert.deepEqual(candidate,{id:'F1',source:'rules',check:'field-name',target:'#user'});
   assert.doesNotMatch(JSON.stringify(evidence),/privatePayload|not-for-provider/);
   return JSON.stringify({hypotheses:[{check:candidate.check,target:candidate.target,severity:4,evidenceId:candidate.id,quote:'"check":"field-name"'}],steps:[]});
 },reprobe:async()=>({ruleFindings:[],performed:[]})});
 assert.equal(result.status,'ok');
 assert.equal(result.returnedSteps,0);
 assert.equal(result.rejectedSteps,0);
 assert.equal(result.confirmed.length,0);
 assert.equal(result.unconfirmed.length,1);
});

test('a selector outside the evidence limit is not truncated into a new allowed target',async()=>{
 const target='#'+'a'.repeat(512);
 const raw={observations:[{target,action:'Enter'}]};
 const result=await runAgent({raw,rubric,provider:async()=>'{"hypotheses":[],"steps":[]}',reprobe:async()=>[]});
 assert.equal(result.status,'ok');
 assert.deepEqual(result.allowedSteps,[]);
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
