import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright';

async function fixture(t,markup) {
  const {outputFiles:[script]}=await build({stdin:{contents:`export * from './site/repair.js';
    export {beginProbe,snapshotFixture} from './site/collector.js';`,resolveDir:process.cwd()},bundle:true,write:false,format:'iife',globalName:'runtime',plugins:[{name:'shim',setup(b){b.onResolve({filter:/^\.\/dom-accessibility\.js$/},()=>({path:fileURLToPath(import.meta.resolve('dom-accessibility-api'))}));}}]});
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const requests=[];
  await page.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
  const reset=async()=>{
    await page.setContent(markup);
    await page.addScriptTag({content:script.text});
  };
  await reset();
  return {page,requests,reset};
}
const op=(op,target,related=null,value=null)=>({op,target,related,value});
const collect=(page,kind,hints)=>page.evaluate(({kind,hints})=>runtime.collectRepair(document,kind,hints),{kind,hints});
async function probe(page,target) {
  await page.evaluate(target=>{window.probe=runtime.beginProbe(document,target);},target);
  await page.locator(target).click();
  return page.evaluate(()=>probe.end());
}
async function apply(page,g,hints,operations) {
  return page.evaluate(({g,hints,operations})=>{
    window.edit=runtime.prepareRepair(document,g.kind,{operations},{nodes:g.nodes,task:g.task,hints});
    edit.apply();
  },{g,hints,operations});
}

test('name inference refuses ambiguous, unrelated, hidden, and noisy preceding siblings',async t=>{
  const {page}=await fixture(t,'<main></main>');
  const cases={
    'label for another control':'<input id="other"><label for="other">Account code</label><input id="field" required>',
    'ARIA source for another control':'<input aria-labelledby="caption"><span id="caption">Account code</span><input id="field" required>',
    'interactive descendant':'<span><a href="#other">Account code</a></span><input id="field" required>',
    'competing preceding texts':'<span>Account code</span><span>Station code</span><input id="field" required>',
    'intervening bare text':'<span>Account code</span> Station code <input id="field" required>',
    'wrapper with multiple controls':'<span>Account code</span><div><input id="field" required><input aria-label="Station code"></div>',
    'hidden descendant':'<span>Station <strong hidden>Account</strong></span><input id="field" required>',
    'visually distant text':'<span style="margin-right:110px">Station code</span><input id="field" required>',
    'screen-reader-only styled text':'<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">Station code</span><input id="field" required>',
    'punctuation only':'<small>***</small><input id="field" required>',
    'required marker':'<span>(required)</span><input id="field" required>',
    'overlong text':`<div>${'Station'.repeat(12)}</div><input id="field" required>`,
  };
  for (const [scenario,markup] of Object.entries(cases)) await t.test(scenario,async()=>{
    await page.locator('main').evaluate((main,markup)=>{main.innerHTML=`<form>${markup}<button>Check</button></form>`;},markup);
    const g=await collect(page,'form',{findings:[{check:'field-name',target:'#field'}]});
    assert.equal(g.task?.field,'#field',g.reason);
    assert.equal(g.nodes.some(node=>node.purposes.includes('label')),false);
  });
});

test('confirmed field disambiguates multiple candidates; CSS error restores and no value leaves the page',async t=>{
  const {page,requests,reset}=await fixture(t,`<style>#notice {display:flex}</style><main>
    <form novalidate><label>Crate code <input required value="ready"></label><button>Scan crate</button></form>
    <form id="dispatch" action="https://never.invalid/" novalidate>
      <label>Batch <input id="batch" required value="ready"></label>
      <span>Routing tag</span><input id="route" required>
      <p id="notice" style="color:red;display:none">Each parcel needs a routing tag.</p>
      <button id="record">Log parcel</button>
    </form></main><script>document.querySelector('#dispatch').onsubmit=e=>{
      e.preventDefault(); document.querySelector('#notice').style.removeProperty('display');
    };</script>`);
  const p=await probe(page,'#record');
  const hints={findings:p.findings.filter(f=>f.target==='#route'),observations:[{action:'pointer',target:'#record',evidence:p.evidence,dialog:p.dialog}]};
  assert.ok(hints.findings.some(f=>f.check==='error-description'),JSON.stringify(p.findings));
  await page.locator('#notice').evaluate(el=>el.style.display='none');
  assert.equal((await collect(page,'form')).reason,'form-field-ambiguous');
  const g=await collect(page,'form',hints);
  assert.equal(g.task?.field,'#route');
  assert.equal(g.task?.error,'#notice');
  await reset();
  const {field,form,error,submit,valid}=g.task;
  await apply(page,g,hints,[op('linkLabel',field,g.nodes.find(n=>n.purposes.includes('label')).selector),op('markInvalidAndDescribe',field,error),op('focusFirstInvalidOnSubmit',form)]);
  await page.locator(submit).press('Enter');
  await page.locator(field).evaluate(el=>{if(el!==document.activeElement) throw Error('missing error focus');});
  assert.equal(await page.locator(error).evaluate(el=>getComputedStyle(el).display),'flex');
  await page.keyboard.insertText(valid);
  assert.equal(await page.locator(error).isHidden(),true);
  await page.locator(submit).press('Enter');
  assert.equal(await page.evaluate(()=>runtime.checkRepair(document,'form').taskRecovered),true);
  await page.locator('#batch').press('Enter');
  assert.equal(await page.locator('#batch').inputValue(),'ready');
  assert.deepEqual(requests,[]);
  await page.evaluate(()=>edit.rollback());
  assert.equal(await page.locator(error).getAttribute('style'),'color:red;display:none');
  await page.locator(field).fill('');
  await page.locator(error).evaluate(el=>{el.style.display='inline-flex';});
  const shown=await collect(page,'form',hints);
  await apply(page,shown,hints,[op('markInvalidAndDescribe',field,error),op('focusFirstInvalidOnSubmit',form)]);
  await page.locator(submit).press('Enter');
  assert.equal(await page.locator(error).evaluate(el=>el.style.display),'inline-flex');
  await page.evaluate(()=>edit.rollback());
});

test('raw opening transitions select a nonadjacent opener for a CSS-hidden fixed overlay',async t=>{
  const {page,reset}=await fixture(t,`<style>#sheet {display:grid;position:fixed;inset:1em}</style>
    <main><header><button id="inspect">Inspect cargo</button><button id="also">Check status</button></header>
    <aside><button id="outside">Shipments</button></aside>
    <div id="sheet" style="display:none"><h2>Cargo manifest</h2><button id="first">Contents</button><button id="last">Weights</button></div>
    </main><script>for(const id of ['inspect','also']) document.getElementById(id).onclick=()=>document.getElementById('sheet').style.removeProperty('display');</script>`);
  const p=await probe(page,'#inspect');
  assert.equal(p.dialog?.target,'#sheet');
  await reset();
  const q=await probe(page,'#also');
  const row=(target,p)=>({action:'pointer',target,dialog:p.dialog,evidence:p.evidence});
  const hints={findings:p.findings,observations:[row('#inspect',p)]};
  assert.ok(hints.findings.some(f=>f.check==='dialog-entry'));
  const opened=await collect(page,'modal',hints);
  assert.equal(opened.task?.opener,'#inspect');
  await reset();
  assert.equal((await collect(page,'modal')).reason,'dialog-container-missing');
  assert.equal((await collect(page,'modal',{...hints,findings:[]})).task?.container,'#sheet');
  assert.equal((await collect(page,'modal',{...hints,observations:[...hints.observations,row('#also',q)]})).reason,'dialog-opener-ambiguous');
  assert.equal((await collect(page,'modal',{...hints,observations:[row('#inspect',{...p,evidence:{...p.evidence,changes:[]}})]})).reason,'dialog-opener-unobserved');
  assert.equal((await collect(page,'modal',{...hints,observations:[row('#inspect',{...p,dialog:{...p.dialog,target:'#outside'}})]})).reason,'dialog-opener-unobserved');
  const {container,opener,title,first,last}=opened.task;
  await assert.rejects(apply(page,{...opened,task:{...opened.task,opener:'#also'}},hints,[op('dialogize',container,opener,title)]),/REPAIR_PROPOSAL_DENIED/);
  await apply(page,opened,hints,[op('dialogize',container,opener,title)]);
  for(let i=0;i<2;i++) {
    await page.locator(opener).press('Enter');
    await page.getByRole('dialog',{name:'Cargo manifest'}).waitFor();
    assert.equal(await page.locator(container).evaluate(el=>getComputedStyle(el).display),'grid');
    assert.equal(await page.evaluate(()=>document.activeElement.id),first.slice(1));
    await page.locator('#outside').evaluate(el=>el.focus());
    assert.equal(await page.evaluate(()=>document.activeElement.id),first.slice(1));
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.id),last.slice(1));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator(container).isHidden(),true);
    assert.equal(await page.evaluate(()=>document.activeElement.id),opener.slice(1));
  }
  assert.equal(await page.evaluate(()=>runtime.checkRepair(document,'modal').taskRecovered),true);
  await page.evaluate(()=>edit.rollback());
  assert.equal(await page.locator(container).getAttribute('role'),null);
  assert.equal(await page.locator(container).getAttribute('style'),'display:none');
});

test('a stylesheet visibility gate is repaired without losing layout or mutating the stylesheet',async t=>{
  const {page,reset}=await fixture(t,`<style>.covered {display:flex;visibility:hidden}</style>
    <button id="show">View station</button><div><p>Schedules</p></div>
    <section id="station" role="dialog" class="covered"><h2>Weather station</h2><button>View chart</button></section>
    <script>document.getElementById('show').onclick=()=>document.getElementById('station').classList.remove('covered');</script>`);
  const p=await probe(page,'#show');
  const hints={findings:p.findings,observations:[{action:'pointer',target:'#show',dialog:p.dialog,evidence:p.evidence}]};
  await reset();
  const g=await collect(page,'modal',hints);
  assert.equal(g.task?.opener,'#show');
  const {container,opener,title}=g.task;
  await apply(page,g,hints,[op('dialogize',container,opener,title)]);
  await page.locator(opener).press('Enter');
  assert.equal(await page.locator(container).evaluate(el=>getComputedStyle(el).display),'flex');
  assert.equal(await page.locator(container).isVisible(),true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator(container).isHidden(),true);
  await page.evaluate(()=>edit.rollback());
  assert.equal(await page.locator(container).getAttribute('style'),null);
  assert.equal(await page.locator(container).getAttribute('class'),'covered');
});
