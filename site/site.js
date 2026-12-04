import {snapshotFixture} from './collector.js';
import {runMockRepair} from './mock-repair.js';
import {attachLiveFlow, previewResult, supportsLiveRepair} from './live-preview.js';
const allowed=new Set(['form','modal','controls','alerts','control']);
const iframe=document.querySelector('#fixture');
const status=document.querySelector('#status');
const load=document.querySelector('#load');
const collect=document.querySelector('#collect');
const repair=document.querySelector('#repair');
const live=document.querySelector('#live');
const results=document.querySelector('#results');
let kind='form', busy=false, frameReady=false;
function sync() {
  load.disabled=busy;
  collect.disabled=repair.disabled=live.disabled=busy || !frameReady || flow.active;
  live.textContent=supportsLiveRepair(kind)?'Start live keyboard repair':'Ask live model about this snapshot';
}
const flow=attachLiveFlow({iframe,status,results,live,sync});
function ready(){
  frameReady=iframe.contentDocument?.URL===iframe.src && !!iframe.contentDocument.querySelector('main');
  flow.onLoad(iframe.contentDocument);
  sync();
  if(!busy && !flow.active)status.textContent=frameReady?'Fixture ready.':'Fixture unavailable.';
}
iframe.addEventListener('load',ready);
if (iframe.contentDocument?.readyState==='complete' && iframe.contentDocument.querySelector('main')) ready();
load.addEventListener('click',()=>{
  const selected=document.querySelector('#fixture-picker').value;
  if(!allowed.has(selected))return;
  flow.clear(); kind=selected; frameReady=false; sync();
  results.textContent=''; status.textContent='Loading fixture.';
  iframe.src=`fixtures/${selected}.html`;
});
collect.addEventListener('click',async()=>{
  busy=load.disabled=collect.disabled=repair.disabled=live.disabled=true; status.textContent='Collecting snapshot.';
  try {const raw=await snapshotFixture(iframe.contentDocument); results.textContent=JSON.stringify(raw,null,2); status.textContent='Snapshot complete.';}
  catch {results.textContent=''; status.textContent='Collection failed.';}
  finally {busy=load.disabled=collect.disabled=repair.disabled=live.disabled=false; collect.focus();}
});
repair.addEventListener('click',async()=>{
  busy=load.disabled=collect.disabled=repair.disabled=live.disabled=true;
  status.textContent='Running mock repair.'; results.textContent='';
  try {
    const url=iframe.getAttribute('src');
    await new Promise(resolve=>{iframe.addEventListener('load',resolve,{once:true}); iframe.src=url;});
    const result=await runMockRepair(iframe.contentDocument);
    results.textContent=JSON.stringify(result,null,2);
    status.textContent='Mock repair complete.';
  } catch { status.textContent='Mock repair failed.'; }
  finally {busy=load.disabled=collect.disabled=repair.disabled=live.disabled=false; repair.focus();}
});
live.addEventListener('click',async()=>{
  if(supportsLiveRepair(kind)) {await flow.start(kind); return;}
  busy=load.disabled=collect.disabled=repair.disabled=live.disabled=true;
  status.textContent='Requesting live snapshot analysis.'; results.textContent='';
  try {
    const {elements}=await snapshotFixture(iframe.contentDocument);
    const result=await previewResult({initial:elements,observations:[]});
    results.textContent=JSON.stringify(result,null,2);
    status.textContent=result.mode==='REPLAY'?'REPLAY — saved live-model results, not a new run.':result.mode==='LIVE_HYPOTHESES_ONLY'?'Live hypotheses ready. No finding or repair verified.':'Live snapshot analysis unavailable.';
  } catch {status.textContent='Live analysis failed; no result was verified.';}
  finally {busy=load.disabled=collect.disabled=repair.disabled=live.disabled=false; live.focus();}
});
