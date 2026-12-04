import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { openRepairFixture, serve } from '../scripts/local.mjs';

const form=`<main><form action="https://never.invalid/" novalidate><span>Reading address</span><input type=email name=address required><p hidden>Check the address format.</p><button>Record reading</button></form></main>`;
const modal=`<main><button id="launch.1" aria-controls="rack">Inspect rack</button><section role=dialog id=rack hidden><h2>Rack inventory</h2><button>Inspect first shelf</button><button aria-label="Dismiss">×</button></section><button>Next rack</button></main>`;
async function fixture(t,markup){
  const built=await build({entryPoints:['site/dev-repair.js'],bundle:true,write:false,format:'iife',globalName:'runtime',plugins:[{name:'shim',setup(b){b.onResolve({filter:/^\.\/dom-accessibility\.js$/},()=>({path:fileURLToPath(import.meta.resolve('dom-accessibility-api'))}));}}]});
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const requests=[];
  await page.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
  await page.setContent(markup);
  await page.addScriptTag({content:built.outputFiles[0].text});
  return {page,requests};
}
const collect=(page,kind)=>page.evaluate(kind=>runtime.collectRepair(document,kind),kind);
const check=(page,kind)=>page.evaluate(kind=>runtime.checkRepair(document,kind),kind);
const op=(op,target,related=null,value=null)=>({op,target,related,value});
async function prep(page,grounds,operations){return page.evaluate(({grounds,operations})=>{
  window.edit=runtime.prepareRepair(document,grounds.kind,{operations},grounds);
  return edit.diff;
},{grounds,operations});}

test('discovers no-ID form controls and requires trusted invalid, correction, and valid keys',async t=>{
  const {page,requests}=await fixture(t,form);
  await page.getByText('Record reading').waitFor();
  const g=await collect(page,'form');
  assert.ok(g.task?.field,'discover unlabeled field outside known fixtures');
  const {field,submit,error,valid,invalid}=g.task;
  const diff=await prep(page,g,[op('linkLabel',field,g.nodes.find(n=>n.text==='Reading address').selector),op('markInvalidAndDescribe',field,error),op('focusFirstInvalidOnSubmit',g.task.form)]);
  assert.match(diff,/^-.*<input type="email" name="address" required="">/m);
  assert.match(diff,/^\+.*<input[^>]+aria-labelledby=/m);
  assert.match(diff,/^\+.*focusFirstInvalidOnSubmit/m);
  assert.equal(await page.getByRole('textbox',{name:'Reading address'}).count(),0);
  await page.evaluate(()=>edit.apply());
  assert.equal(await page.getByRole('textbox',{name:'Reading address'}).count(),1);
  assert.equal((await check(page,'form')).verified,false,'a static naming fix is not verified task recovery');
  await page.locator(field).fill(invalid);
  await page.locator(submit).focus();
  await page.evaluate(()=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})));
  assert.equal((await check(page,'form')).taskRecovered,false);
  await page.keyboard.press('Enter');
  assert.equal(await page.locator(field).evaluate(el=>el===document.activeElement),true);
  assert.equal(await page.locator(error).isVisible(),true);
  assert.equal(await page.locator(field).getAttribute('aria-invalid'),'true');
  assert.equal((await check(page,'form')).taskRecovered,false);
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(valid);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const result=await check(page,'form');
  assert.equal(result.taskRecovered,true,JSON.stringify(result));
  assert.equal(result.verified,true);
  assert.deepEqual(result.verifiedPairs.map(x=>x.check).sort(),['error-description','error-focus','field-name','invalid-state']);
  assert.deepEqual(requests,[]);
  await page.locator(field).evaluate(el=>el.removeAttribute('aria-labelledby'));
  assert.equal((await check(page,'form')).verified,false);
  await page.evaluate(()=>edit.rollback());
  assert.equal(await page.locator(field).getAttribute('aria-describedby'),null);
  assert.equal(await page.getByRole('textbox',{name:'Reading address'}).count(),0);
  assert.equal((await check(page,'form')).taskRecovered,false);
});

test('observes trusted modal entry, Tab wraps and return',async t=>{
  const {page}=await fixture(t,modal);
  await page.getByText('Inspect rack').waitFor();
  const g=await collect(page,'modal');
  assert.ok(g.task?.container);
  const {container,opener,title,first,last,close}=g.task;
  assert.equal(close,null,'button text alone must not guess the close control');
  await page.locator(container).evaluate(el=>el.hidden=false);
  await prep(page,g,[op('dialogize',container,opener,title)]);
  await page.evaluate(()=>edit.apply());
  assert.equal(await page.getByRole('dialog',{name:'Rack inventory'}).count(),1);
  assert.equal((await check(page,'modal')).verified,false,'applying while open cannot establish keyboard entry');
  await page.keyboard.press('Escape');
  assert.equal((await check(page,'modal')).taskRecovered,false);
  await page.locator(opener).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator(first).evaluate(el=>el===document.activeElement),true);
  await page.evaluate(()=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true})));
  assert.equal(await page.locator(first).evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.locator(last).evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(first).evaluate(el=>el===document.activeElement),true);
  assert.equal((await check(page,'modal')).taskRecovered,false);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator(container).isHidden(),true);
  const result=await check(page,'modal');
  assert.equal(result.taskRecovered,true,JSON.stringify(result));
  assert.equal(result.verified,true);
  assert.deepEqual(result.verifiedPairs.map(p=>p.check).sort(),['dialog-entry','dialog-name','dialog-return','dialog-trap']);
  await page.getByText('Next rack').evaluate(el=>el.disabled=true);
  assert.equal((await check(page,'modal')).verified,false);
  await page.evaluate(()=>edit.rollback());
  assert.equal(await page.locator(container).isVisible(),true);
  assert.equal(await page.locator(container).getAttribute('aria-labelledby'),null);
});

test('rejects invented selectors, ungrounded text, and a replacement after review',async t=>{
  const {page}=await fixture(t,form);
  const g=await collect(page,'form');
  assert.ok(g.task?.form);
  await assert.rejects(prep(page,g,[op('focusFirstInvalidOnSubmit','main > form')]));
  await assert.rejects(prep(page,g,[op('setAccessibleName',g.task.field,null,'invented')]));
  await assert.rejects(prep(page,g,[{...op('focusFirstInvalidOnSubmit',g.task.form),extra:true}]));
  await prep(page,g,[op('focusFirstInvalidOnSubmit',g.task.form)]);
  await page.locator(g.task.field).evaluate(el=>el.replaceWith(el.cloneNode()));
  await assert.rejects(page.evaluate(()=>edit.apply()));
});

test('state repairs follow explicit DOM relationships; the keyboard shim reuses the click action',async t=>{
  const {page}=await fixture(t,`<main><button id="reveal" aria-controls="meter">Show meter</button><p id="meter" hidden>Level</p>
    <button id="toggle" aria-controls="enabled">Enable meter</button><input id="enabled" type="checkbox">
    <div id="change" role="button">Update meter</div><div id="report" role="status">Idle</div></main>`);
  await page.evaluate(()=>{
    const get=id=>document.getElementById(id);
    get('reveal').addEventListener('click',()=>get('meter').hidden=false);
    get('toggle').addEventListener('click',()=>get('enabled').click());
    get('change').addEventListener('click',()=>get('report').textContent='Updated');
  });
  const g=await collect(page,'generic');
  await assert.rejects(prep(page,g,[op('setExpanded','#reveal','#report')]));
  await prep(page,g,[op('setExpanded','#reveal'),op('setPressed','#toggle'),op('makeKeyboardOperable','#change'),op('makeLiveRegion','#report',null,'polite')]);
  await page.evaluate(()=>edit.apply());
  assert.equal(await page.locator('#reveal').getAttribute('aria-expanded'),'false');
  assert.equal(await page.locator('#toggle').getAttribute('aria-pressed'),'false');
  await page.locator('#reveal').press('Enter');
  await page.locator('#toggle').press('Enter');
  assert.equal(await page.locator('#reveal').getAttribute('aria-expanded'),'true');
  assert.equal(await page.locator('#toggle').getAttribute('aria-pressed'),'true');
  await page.locator('#change').press('Space');
  assert.equal(await page.locator('#report').textContent(),'Updated');
  assert.equal(await page.locator('#report').getAttribute('aria-live'),'polite');
  assert.equal((await check(page,'generic')).taskRecovered,false);
  await page.evaluate(()=>edit.rollback());
  for (const [selector,attribute] of [['#reveal','aria-expanded'],['#toggle','aria-pressed'],['#change','tabindex'],['#report','aria-live']])
    assert.equal(await page.locator(selector).getAttribute(attribute),null);
});

test('the served ESM runtime repairs a form inside the no-submit sandbox', async t=>{
  const root=process.env.LOCALAPPDATA ? resolve(process.env.LOCALAPPDATA,'hermes','cache','scratch') : process.env.TMPDIR || tmpdir();
  const dist=await mkdtemp(resolve(root,'repair-browser-'));
  t.after(()=>rm(dist,{recursive:true,force:true,maxRetries:3}));
  const filename='meter.html';
  const {outputFiles:[shim]}=await build({stdin:{contents:'export { computeAccessibleName, computeAccessibleDescription, getRole } from "dom-accessibility-api";',resolveDir:process.cwd()},bundle:true,write:false,format:'esm'});
  await Promise.all([writeFile(resolve(dist,filename),form),writeFile(resolve(dist,'dom-accessibility.js'),shim.contents),
    cp('site/dev-repair.js',resolve(dist,'dev-repair.js')),cp('site/collector.js',resolve(dist,'collector.js')),
    cp(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')),resolve(dist,'axe.min.js'))]);
  const server=await serve({dist,fixtures:dist,documents:[filename]});
  t.after(()=>server.close());
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const {page,frame}=await openRepairFixture({browser,base:server.url,fixture:filename,external:true});
  const {task,independent}=await page.evaluate(async()=>{
    const [runtime,collector]=await Promise.all([import('/dev-repair.js'),import('/collector.js')]);
    const doc=document.querySelector('iframe').contentDocument;
    const grounds=runtime.collectRepair(doc,'form'), {task,nodes}=grounds;
    const independent=(await collector.snapshotFixture(doc)).findings.find(x=>x.check==='field-name')?.target;
    const label=nodes.find(n=>n.purposes.includes('label')).selector;
    const operations=[{op:'linkLabel',target:task.field,related:label,value:null},
      {op:'markInvalidAndDescribe',target:task.field,related:task.error,value:null},
      {op:'focusFirstInvalidOnSubmit',target:task.form,related:null,value:null}];
    runtime.prepareRepair(doc,'form',{operations},grounds).apply();
    window.proof=()=>runtime.checkRepair(doc,'form');
    return {task,independent};
  });
  assert.equal(independent,task.field,'independent audit and repair use the same canonical no-ID selector');
  const requests=[];
  page.on('request',request=>requests.push(request.url()));
  await frame.locator(task.submit).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(task.valid);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const result=await page.evaluate(()=>proof());
  assert.equal(result.taskRecovered,true,JSON.stringify(result));
  assert.deepEqual(requests,[]);
});
