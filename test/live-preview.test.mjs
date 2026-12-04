import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { previewResult, requestProposal } from '../site/live-preview.js';
const fetcher=(status,body)=>async()=>({status,ok:status<400,json:async()=>body});
test('live hypotheses explicitly are not verified or repaired', async()=>{
 const result=await previewResult({},fetcher(200,{mode:'LIVE_HYPOTHESES_ONLY',hypotheses:[{target:'#field'}],steps:[],verified:false}));
 assert.equal(result.mode,'LIVE_HYPOTHESES_ONLY'); assert.equal(result.verified,false);
});
test('quota fallback is only a labeled, separate recording with receipts',async()=>{
 const file=await readFile(new URL('../site/live-repair-recording.json',import.meta.url),'utf8');
 const result=await previewResult({},async path=>path==='/api/hypothesize'?fetcher(429,{code:'MODEL_BUDGET_EXHAUSTED'})():fetcher(200,JSON.parse(file))());
 assert.equal(result.mode,'REPLAY'); assert.equal(result.currentFixtureVerified,false);
 assert.equal(result.recording.repairs.length,2);
 assert.ok(result.recording.repairs.every(r=>r.providerResponse.status===200&&r.verified&&r.taskRecovered));
});
test('packaged replay discloses dated, development-only provenance with no current verification',async()=>{
 const file=await readFile(new URL('../site/live-repair-recording.json',import.meta.url),'utf8');
 const result=await previewResult({},async path=>path==='/api/hypothesize'?fetcher(429,{code:'MODEL_BUDGET_EXHAUSTED'})():fetcher(200,JSON.parse(file))());
 assert.deepEqual(result.replay,{
   kind:'stored-recording', scope:'development-pages-only', recordedAt:'2026-12-04T13:07:45.738Z', newRun:false,
 });
 assert.equal(result.verified,false);
 assert.equal(result.currentFixtureVerified,false);
});
test('quota exhausted during repair plays a recording and returns no applicable edit',async()=>{
 const recording=JSON.parse(await readFile(new URL('../site/live-repair-recording.json',import.meta.url),'utf8'));
 const result=await requestProposal({kind:'form',candidates:['form-name-validation'],evidence:{supported:true}},new AbortController().signal,async path=>{
   assert.ok(['/api/repair','/live-repair-recording.json'].includes(path));
   return path==='/api/repair'?fetcher(429,{code:'MODEL_BUDGET_EXHAUSTED'})():fetcher(200,recording)();
 });
 assert.equal(result.mode,'REPLAY'); assert.equal(result.currentFixtureVerified,false);
 assert.equal(result.proposal,undefined);
});
