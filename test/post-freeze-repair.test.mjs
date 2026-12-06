import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {createRequire} from 'node:module';
import {mkdtemp,copyFile,rm,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {openRepairFixture,serve} from '../scripts/local.mjs';
import {runRepair} from '../scripts/repair-runtime.mjs';
import {parseRepairRequest} from '../agent/repair-transport.mjs';

const req=createRequire(import.meta.url);
const op=(op,target,related=null,value=null)=>({op,target,related,value});
const workspace=process.env.TMPDIR || resolve(process.env.LOCALAPPDATA ?? '.', 'hermes/cache/scratch');
let scratch,browser;
before(async()=>{
  scratch=await mkdtemp(resolve(workspace,'post-freeze-repair-'));
  await Promise.all(['repair.js','collector.js'].map(asset=>copyFile(resolve('site',asset),resolve(scratch,asset))));
  await copyFile(req.resolve('axe-core/axe.min.js'),resolve(scratch,'axe.min.js'));
  await build({stdin:{contents:'export {computeAccessibleName,computeAccessibleDescription,getRole} from "dom-accessibility-api";',resolveDir:process.cwd()},bundle:true,format:'esm',outfile:resolve(scratch,'dom-accessibility.js')});
  browser=await chromium.launch();
});
after(async()=>{await browser?.close();if(scratch)await rm(scratch,{recursive:true,force:true});});

async function fixture(t,html){
  const name=`${t.name.replace(/[^a-z0-9]+/gi,'-')}.html`;
  await writeFile(resolve(scratch,name),`<!doctype html><html lang="en"><title>Warehouse</title><main><h1>Warehouse</h1>${html}</main>`);
  const server=await serve({fixtures:scratch,documents:[name],dist:scratch});
  t.after(()=>server.close());
  const lease={browser,base:server.url,fixture:name,external:true};
  const state=await openRepairFixture(lease);
  t.after(()=>state.close());
  const snapshot=()=>state.page.evaluate(async()=>{
    const {snapshotFixture}=await import('/collector.js');
    return snapshotFixture(document.querySelector('iframe').contentDocument);
  });
  const probe=async(target,key='Enter')=>{
    await state.frame.locator(target).focus();
    await state.page.evaluate(async target=>{
      const {beginProbe}=await import('/collector.js');
      window.probe=beginProbe(document.querySelector('iframe').contentDocument,target);
    },target);
    await state.page.keyboard.press(key);
    const result=await state.page.evaluate(()=>probe.end());
    return {findings:result.findings,observations:[{action:key,target,evidence:result.evidence,dialog:result.dialog}]};
  };
  const repair=(raw,confirmed,pick)=>runRepair({...lease,raw,agent:{status:'ok',confirmed},provider:async request=>{
    parseRepairRequest(request);
    return {operations:pick(request)};
  }});
  return {snapshot,probe,repair};
}
const label=req=>req.evidence.nodes.find(n=>n.purposes.includes('label'));
const labelOnly=req=>[op('linkLabel',req.task.field,label(req).selector)];
const confirmed=(raw,checks)=>raw.findings.filter(f=>checks.includes(f.check)).map(({check,target})=>({check,target}));
const route=`<style>.row{display:flex;gap:8px;align-items:center} input{width:11em}</style>`;

test('a nested following caption supplies a field name without validation credit',async t=>{
  const f=await fixture(t,`${route}<form><div class="row"><div><input id="bin" required></div><div id="caption"><span>Dispatch <strong>bay</strong></span></div></div><button>Record</button></form>`);
  const raw=await f.snapshot(), findings=confirmed(raw,['field-name']);
  const repair=await f.repair(raw,findings,req=>{
    assert.equal(label(req).text,'Dispatch bay');
    assert.equal(label(req).selector,'#caption');
    return labelOnly(req);
  });
  assert.equal(repair.status,'verified',JSON.stringify({reason:repair.reason,newIssues:repair.newIssues,attempted:repair.attempted?.task}));
  assert.deepEqual(repair.verifiedPairs,findings);
  assert.equal(repair.taskRecovered,false);
});

test('a caption next to an explicitly named peer cannot name another field',async t=>{
  const f=await fixture(t,`<style>.row{display:flex;align-items:center}#caption{margin-left:3px;margin-right:38px}</style>
    <form><div class="row"><input id="named" aria-label="Bin code"><span id="caption">Bin code</span><input id="unnamed" required></div><button>Record</button></form>`);
  const raw=await f.snapshot(), findings=confirmed(raw,['field-name']);
  assert.deepEqual(findings,[{check:'field-name',target:'#unnamed'}]);
  let calls=0;
  const repair=await f.repair(raw,findings,req=>{calls++;return labelOnly(req);});
  assert.deepEqual({calls,pairs:repair.verifiedPairs},{calls:0,pairs:[]});
  assert.equal(repair.reason,'FORM_NAME_SOURCE_UNGROUNDED');
});

test('competing surrounding labels never reach the injected decision function',async t=>{
  const f=await fixture(t,`${route}<form><div class="row"><span>Crate code</span><input required id="crate"><span>Rail code</span></div><button>Record</button></form>`);
  const raw=await f.snapshot(); let calls=0;
  const repair=await f.repair(raw,confirmed(raw,['field-name']),()=>{calls++;return [];});
  assert.equal(repair.reason,'FORM_NAME_SOURCE_UNGROUNDED');
  assert.equal(calls,0);
});

for(const [title,prefix,body,name] of [
  ['passive text','Review rack','<p id="caption">Rack <strong>manifest</strong></p>','Rack manifest'],
  ['observed opener','Show rack manifest','','Show rack manifest'],
])test(`titleless dialog uses ${title} and proves real keyboard return`,async t=>{
  const f=await fixture(t,`<button id="reveal" aria-label="${prefix}"><span aria-hidden="true">+</span></button><div>Storage</div>
    <section hidden role="dialog" aria-modal="true" id="sheet">${body}<button id="first">Inventory</button><button id="last">Dimensions</button></section>
    <script>reveal.onclick=()=>sheet.hidden=false;</script>`);
  const raw=await f.probe('#reveal'), findings=confirmed(raw,['dialog-name','dialog-entry']);
  assert.ok(findings.length);
  const repair=await f.repair(raw,findings,req=>{
    assert.equal(req.task.title,body?'#caption':'#reveal');
    return [op('dialogize',req.task.container,req.task.opener,req.task.title)];
  });
  assert.equal(repair.status,'verified',JSON.stringify({reason:repair.reason,newIssues:repair.newIssues,attempted:repair.attempted?.task}));
  assert.deepEqual(repair.verifiedPairs,findings);
  assert.deepEqual(repair.attempted.task,{keyboardEntry:true,wrapForward:true,wrapBackward:true,closed:true,returnedFocus:true});
  if(!body) assert.ok(repair.diff.includes(`aria-label="${name}"`));
});

for(const modalClaim of ['', ' aria-modal="true"'])test(`native show() cannot authorize trapping focus (${modalClaim?'declared modal':'nonmodal'})`,async t=>{
  const f=await fixture(t,`<button id="reveal">Review manifest</button>
    <dialog id="sheet"${modalClaim}><p id="caption">Rack manifest</p><button id="first">Inventory</button><button id="last">Dimensions</button></dialog>
    <button id="outside">Continue outside</button><script>reveal.onclick=()=>sheet.show();</script>`);
  const raw=await f.probe('#reveal'), findings=confirmed(raw,['dialog-name']);
  assert.deepEqual(findings,[{check:'dialog-name',target:'#sheet'}]);
  let calls=0;
  const repair=await f.repair(raw,findings,req=>{calls++;return [op('dialogize',req.task.container,req.task.opener,req.task.title)];});
  assert.deepEqual({calls,pairs:repair.verifiedPairs},{calls:0,pairs:[]});
  assert.equal(repair.reason,'dialog-modal-not-established');
});

test('native showModal() remains eligible for a titleless repair',async t=>{
  const f=await fixture(t,`<button id="reveal">Review manifest</button>
    <dialog id="sheet"><p id="caption">Rack manifest</p><button id="first">Inventory</button><button id="last">Dimensions</button></dialog>
    <button id="outside">Continue outside</button><script>reveal.onclick=()=>sheet.showModal();</script>`);
  const raw=await f.probe('#reveal'), findings=confirmed(raw,['dialog-name']);
  assert.deepEqual(findings,[{check:'dialog-name',target:'#sheet'}]);
  const repair=await f.repair(raw,findings,req=>[op('dialogize',req.task.container,req.task.opener,req.task.title)]);
  assert.deepEqual(repair.verifiedPairs,findings);
  assert.deepEqual(repair.attempted.task,{keyboardEntry:true,wrapForward:true,wrapBackward:true,closed:true,returnedFocus:true});
});

test('a generic opener and dialog button text are not dialog names',async t=>{
  const f=await fixture(t,`<button id="reveal">Open</button><section hidden role="dialog" aria-modal="true" id="sheet"><button>Close</button></section><script>reveal.onclick=()=>sheet.hidden=false;</script>`);
  const raw=await f.probe('#reveal'); let calls=0;
  const repair=await f.repair(raw,confirmed(raw,['dialog-name']),()=>{calls++;return [];});
  assert.equal(repair.reason,'dialog-title-missing');
  assert.equal(calls,0);
});

test('two plausible dialog captions are refused even when the opener has a name',async t=>{
  const f=await fixture(t,`<button id="reveal">Show rack manifest</button><section hidden role="dialog" aria-modal="true" id="sheet">
    <p>Rack manifest</p><p>Pending shipment</p><button>Close</button></section><script>reveal.onclick=()=>sheet.hidden=false;</script>`);
  const raw=await f.probe('#reveal'); let calls=0;
  const repair=await f.repair(raw,confirmed(raw,['dialog-name']),()=>{calls++;return [];});
  assert.equal(repair.reason,'dialog-title-ambiguous');
  assert.equal(calls,0);
});

test('a caption rendered offscreen on opening is not sent as a dialog name',async t=>{
  const f=await fixture(t,`<style>#caption{position:absolute;left:-10000px}</style><button id="reveal">Open</button>
    <section hidden role="dialog" aria-modal="true" id="sheet"><p id="caption">Rack manifest</p><button>Close</button></section>
    <script>reveal.onclick=()=>sheet.hidden=false;</script>`);
  const raw=await f.probe('#reveal'); let calls=0;
  const repair=await f.repair(raw,confirmed(raw,['dialog-name']),()=>{calls++;return [];});
  assert.equal(repair.reason,'dialog-title-not-reproduced');
  assert.equal(calls,0);
});

for(const [kind,caption] of [
  ['caption','<p class="clip">Rack manifest</p>'],
  ['ancestor','<div class="clip"><p>Rack manifest</p></div>'],
])test(`a zero-height overflow-clipped ${kind} cannot name a dialog`,async t=>{
  const f=await fixture(t,`<style>.clip{height:0;overflow:hidden;margin:0}.clip p{margin:0}</style>
    <button id="reveal">Open</button><section hidden role="dialog" aria-modal="true" id="sheet">
    ${caption}<button id="first">Inventory</button><button id="last">Dimensions</button></section>
    <script>reveal.onclick=()=>sheet.hidden=false;</script>`);
  const raw=await f.probe('#reveal'), findings=confirmed(raw,['dialog-name']);
  assert.deepEqual(findings,[{check:'dialog-name',target:'#sheet'}]);
  let calls=0;
  const repair=await f.repair(raw,findings,req=>{calls++;return [op('dialogize',req.task.container,req.task.opener,req.task.title)];});
  assert.deepEqual({calls,pairs:repair.verifiedPairs},{calls:0,pairs:[]});
  assert.equal(repair.reason,'dialog-title-not-reproduced');
});

const relocated=(duplicate='')=>`<form id="freight" novalidate>
  <div id="slot"><label for="order">Order key</label><input id="order" name="dispatch" required><p id="warning" data-error hidden>Enter an order key.</p></div>
  <div id="moved"></div>${duplicate}<button id="send">Record order</button></form>
  <script>const field=document.getElementById('order'); freight.onsubmit=event=>{event.preventDefault();if(!field.validity.valid){moved.append(field,warning);field.id='refreshed';warning.hidden=false;}};
  send.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();freight.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:send}));}};</script>`;

test('a refreshed collector target resolves through its observed form and preserves the exact original pairs',async t=>{
  const f=await fixture(t,relocated());
  const raw=await f.probe('#send'), findings=confirmed(raw,['error-focus','error-description']);
  assert.deepEqual(findings.map(row=>row.check).sort(),['error-description','error-focus']);
  assert.ok(findings.every(row=>row.target==='#refreshed'));
  const repair=await f.repair(raw,findings,req=>{
    assert.equal(req.task.form,'#freight');
    assert.equal(req.task.field,'#order');
    assert.ok(req.evidence.findings.every(row=>row.target==='#order'));
    return [op('markInvalidAndDescribe',req.task.field,req.task.error),op('focusFirstInvalidOnSubmit',req.task.form)];
  });
  assert.equal(repair.status,'verified',JSON.stringify({reason:repair.reason,newIssues:repair.newIssues,attempted:repair.attempted?.task}));
  assert.deepEqual(repair.verifiedPairs,findings);
  assert.ok(repair.attempted.verifiedPairs.some(row=>row.check==='invalid-state'&&row.target==='#order'));
  assert.equal(repair.taskRecovered,true);
  let calls=0;
  const unobserved=await f.repair({findings:raw.findings},findings,()=>{calls++;return [];});
  assert.equal(unobserved.reason,'form-finding-target-invalid');
  assert.equal(calls,0);
});

test('a refreshed collector target with a duplicate field identity is refused',async t=>{
  const f=await fixture(t,relocated('<input name="dispatch" aria-label="Other order">'));
  const raw=await f.probe('#send'), findings=confirmed(raw,['error-description']);
  assert.ok(findings.length);
  let calls=0;
  const repair=await f.repair(raw,findings,()=>{calls++;return [];});
  assert.equal(repair.reason,'form-finding-target-invalid');
  assert.equal(calls,0);
});

for(const name of ['name="shipment"',''])test(`a reused field ID cannot credit an unrelated required field (${name?'duplicate name':'no name attribute'})`,async t=>{
  const f=await fixture(t,`<form id="dispatch" novalidate>
    <div><input id="original" ${name} required aria-label="Shipment number" value="ready"><p id="actual-error" data-error hidden>Enter a shipment number.</p></div>
    <div><input id="current" ${name} required aria-label="Bin number" value="ready"><p id="decoy-error" data-error hidden>Enter a bin number.</p></div>
    <button id="send">Record</button></form>
    <script>
      const a=document.querySelector('#original'), b=document.querySelector('#current');
      send.onkeydown=event=>{if(event.key==='Enter'){
        event.preventDefault();
        dispatch.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:send}));
      }};
      dispatch.onsubmit=event=>{
        event.preventDefault(); b.id='other'; a.id='current'; a.value=''; a.setAttribute('aria-invalid','true');
        document.querySelector('#actual-error').hidden=false;
        document.querySelector('#decoy-error').hidden=b.validity.valid;
      };
    </script>`);
  const raw=await f.probe('#send'), findings=confirmed(raw,['error-description']);
  assert.deepEqual(findings,[{check:'error-description',target:'#current'}]);
  let calls=0;
  const repair=await f.repair(raw,findings,req=>{
    calls++;
    return [op('markInvalidAndDescribe',req.task.field,req.task.error),op('focusFirstInvalidOnSubmit',req.task.form)];
  });
  assert.deepEqual({calls,pairs:repair.verifiedPairs},{calls:0,pairs:[]});
  assert.equal(repair.reason,'form-finding-target-invalid');
});
