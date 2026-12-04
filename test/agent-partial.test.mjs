import test from 'node:test';
import assert from 'node:assert/strict';
import {runAgent} from '../agent/core.mjs';
const raw={initial:{'#email':{visible:true,name:''}},observations:[{target:'#send',action:'pointer',formMode:'invalid'}]};
const valid={target:'#email',check:'field-name',severity:2,evidenceId:'S1',quote:'"name":""'};
const step={target:'#send',action:'submit-invalid',valueMode:'invalid'};
test('a denied probe is counted without discarding valid probes or hypotheses',async()=>{
 const result=await runAgent({raw,rubric:'',provider:async ({allowedSteps})=>{assert.ok(allowedSteps.some(x=>JSON.stringify(x)===JSON.stringify(step)));return JSON.stringify({hypotheses:[valid],steps:[{...step,target:'#unseen'},step]});},reprobe:async packet=>{assert.deepEqual(packet.steps,[step]);return [valid];}});
 assert.equal(result.status,'ok');assert.equal(result.confirmed.length,1);assert.equal(result.rejectedSteps,1);
});
test('retry receives specific citation failure and retains first good hypothesis if retry fails',async()=>{
 let calls=0;
 const result=await runAgent({raw,rubric:'',provider:async({feedback})=>{if(++calls===1)return JSON.stringify({hypotheses:[valid,{...valid,check:'invalid-state',quote:'fabricated quote'}],steps:[]});assert.deepEqual(feedback,[{index:1,code:'QUOTE_NOT_LITERAL'}]);throw Error('MODEL_TIMEOUT');},reprobe:async({hypotheses})=>hypotheses});
 assert.equal(calls,2);assert.equal(result.status,'ok');assert.deepEqual(result.hypotheses,[valid]);assert.deepEqual(result.errors,['MODEL_SCHEMA_OR_UNGROUNDED','MODEL_TIMEOUT']);assert.equal(result.rejectedHypotheses,1);
});
