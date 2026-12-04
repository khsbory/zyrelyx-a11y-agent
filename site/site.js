import {snapshotFixture} from './collector.js';
const allowed=new Set(['form','modal','controls','alerts','control']);
const iframe=document.querySelector('#fixture');
const status=document.querySelector('#status');
const load=document.querySelector('#load');
const collect=document.querySelector('#collect');
const results=document.querySelector('#results');
function ready(){ collect.disabled=false; status.textContent='Fixture ready.'; }
iframe.addEventListener('load',ready);
if (iframe.contentDocument?.readyState==='complete' && iframe.contentDocument.querySelector('main')) ready();
load.addEventListener('click',()=>{
  const selected=document.querySelector('#fixture-picker').value;
  if(!allowed.has(selected))return;
  results.textContent=''; collect.disabled=true; status.textContent='Loading fixture.';
  iframe.src=`fixtures/${selected}.html`;
});
collect.addEventListener('click',async()=>{
  load.disabled=collect.disabled=true; status.textContent='Collecting snapshot.';
  try {const raw=await snapshotFixture(iframe.contentDocument); results.textContent=JSON.stringify(raw,null,2); status.textContent='Snapshot complete.';}
  catch {results.textContent=''; status.textContent='Collection failed.';}
  finally {load.disabled=collect.disabled=false;}
});
