import assert from 'node:assert/strict';
import test from 'node:test';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { serve } from '../scripts/local.mjs';
import { runDevelopmentRepair } from '../scripts/dev-eval.mjs';
import { makeRepairProvider } from '../agent/repair-transport.mjs';

const require = createRequire(import.meta.url);

async function fixture(t, kind) {
  const dist = await mkdtemp(resolve(process.env.TMPDIR || tmpdir(),'fixproof-dev-test-'));
  t.after(() => rm(dist,{recursive:true,force:true,maxRetries:3}));
  await mkdir(resolve(dist,'fixtures'));
  for (const asset of [`fixtures/${kind}.html`,'fixtures/fixture.js','site/dev-repair.js','site/collector.js'])
    await cp(asset,resolve(dist,asset.replace(/^site\//,'')));
  await cp(require.resolve('axe-core/axe.min.js'),resolve(dist,'axe.min.js'));
  const {outputFiles:[bundle]} = await build({stdin:{contents:'export { computeAccessibleName, computeAccessibleDescription, getRole } from "dom-accessibility-api";',resolveDir:process.cwd()},bundle:true,write:false,format:'esm'});
  await writeFile(resolve(dist,'dom-accessibility.js'),bundle.contents);
  const server = await serve({dist});
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url+'__bench__/');
  const frame = await (await page.locator('iframe').elementHandle()).contentFrame();
  await frame.goto(server.url+`fixtures/${kind}.html`);
  return {browser,page,frame,server};
}

test('bundled form recovers only after trusted invalid and valid keyboard submission', async t => {
  const {page,frame,server} = await fixture(t,'form');
  await frame.locator('#email').waitFor();
  assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),0);
  assert.equal((await page.request.get(server.url+'dev-repair.js')).status(),200,'same local browser entry must serve the repair module');
  const before = await frame.evaluate(async () => {
    const m = await import('/dev-repair.js');
    const initial = m.collectRepair(document,'form');
    try { m.prepareRepair(document,'form',{recipe:'form-name-validation',html:'<b>no</b>'}); throw new Error('accepted extra keys'); }
    catch (error) { if (error.message === 'accepted extra keys') throw error; }
    window.edit = m.prepareRepair(document,'form',{recipe:initial.candidates[0]});
    return initial;
  });
  assert.deepEqual(before.candidates,['form-name-validation']);
  assert.ok(before.findings.some(f => f.check === 'field-name' && f.target === '#email'));
  assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),0,'preparing is inert');
  await frame.evaluate(() => window.edit.apply());
  assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),1);
  const check = () => frame.evaluate(async () => (await import('/dev-repair.js')).checkRepair(document,'form'));
  await frame.evaluate(() => {
    const field = document.querySelector('#email');
    const send = document.querySelector('#send');
    send.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    document.querySelector('#contact').dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:send}));
    field.value = 'test@example.invalid';
    field.dispatchEvent(new InputEvent('input',{bubbles:true}));
    send.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    field.value = '';
  });
  assert.equal((await check()).taskRecovered,false);
  const requests=[];
  page.on('request', request => requests.push(request.url()));
  await frame.locator('#send').focus();
  await page.keyboard.press('Enter');
  assert.equal(await frame.locator('#email').evaluate(el => el === document.activeElement),true);
  assert.equal(await frame.locator('#email').getAttribute('aria-invalid'),'true');
  assert.equal(await frame.locator('#email-error').isVisible(),true);
  assert.equal((await check()).taskRecovered,false);
  await page.keyboard.insertText('test@example.invalid');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const result = await check();
  assert.equal(result.verified,true,JSON.stringify(result));
  assert.equal(result.taskRecovered,true,JSON.stringify(result));
  assert.deepEqual(result.verifiedPairs.map(x=>x.check).sort(),['error-description','error-focus','field-name','invalid-state']);
  assert.deepEqual(requests,[],'repair must stay in the fixture');
  await frame.locator('#email').evaluate(el => el.setAttribute('aria-label','Wrong name'));
  assert.equal((await check()).verified,false,'retained computed naming matters');
  await frame.evaluate(() => window.edit.rollback());
  assert.equal(await frame.locator('#email').getAttribute('aria-describedby'),null);
  assert.equal(await frame.locator('label[for="email"]').count(),0);
  assert.equal((await check()).taskRecovered,false);
});

test('bundled modal proves trusted entry, both focus boundaries, and close return', async t => {
  const {page,frame} = await fixture(t,'modal');
  const collect = () => frame.evaluate(async () => (await import('/dev-repair.js')).collectRepair(document,'modal'));
  const check = () => frame.evaluate(async () => (await import('/dev-repair.js')).checkRepair(document,'modal'));
  const opener = frame.locator('#open-dialog');
  const dialog = frame.locator('#preferences');
  const active = () => frame.evaluate(() => document.activeElement.id);
  await opener.waitFor();
  assert.deepEqual((await collect()).candidates,['modal-name-focus']);
  await opener.focus();
  await page.keyboard.press('Enter');
  assert.equal(await active(),'open-dialog','pristine fixture does not focus the dialog');
  assert.equal((await collect()).evidence.open,true);
  await frame.evaluate(async () => {
    window.edit = (await import('/dev-repair.js')).prepareRepair(document,'modal',{recipe:'modal-name-focus'});
    window.edit.apply();
  });
  assert.equal(await frame.getByRole('dialog',{name:'Preferences'}).count(),1);
  assert.equal(await active(),'first-dialog');
  await page.keyboard.press('Escape');
  assert.equal((await check()).taskRecovered,false,'initial DOM edit plus only closing does not prove the task');
  assert.equal(await active(),'open-dialog');
  await page.keyboard.press('Enter');
  assert.equal(await active(),'first-dialog');
  await frame.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true})));
  assert.equal(await active(),'first-dialog','synthetic keys do not drive containment');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await active(),'close-dialog');
  await page.keyboard.press('Tab');
  assert.equal(await active(),'first-dialog');
  assert.equal((await check()).taskRecovered,false);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.equal(await dialog.isHidden(),true);
  assert.equal(await active(),'open-dialog');
  const result = await check();
  assert.equal(result.verified,true,JSON.stringify(result));
  assert.equal(result.taskRecovered,true,JSON.stringify(result));
  assert.deepEqual(result.verifiedPairs.map(x=>x.check).sort(),['dialog-entry','dialog-name','dialog-return','dialog-trap']);
  await frame.locator('#after-dialog').evaluate(el => { el.disabled = true; });
  assert.equal((await check()).verified,false,'an unrelated broken outside action blocks verification');
  await frame.evaluate(() => window.edit.rollback());
  assert.equal(await dialog.getAttribute('aria-modal'),null);
  assert.equal(await dialog.getAttribute('aria-labelledby'),null);
  assert.equal(await dialog.isVisible(),true,'rollback restores the pre-application open state');
  assert.equal(await opener.getAttribute('inert'),null);
});

test('development modal runner requests only after independent confirmation, then rechecks generic scans', async t => {
  const {browser,server} = await fixture(t,'modal');
  let reserves=0, calls=0, responses=0;
  const hypothesis = {check:'dialog-name',target:'#preferences'};
  const provider = makeRepairProvider({env:{FIXPROOF_MODEL_API_KEY:'test-only',FIXPROOF_MODEL_ID:'fake',FIXPROOF_DAILY_CALL_LIMIT:'2',
    FIXPROOF_MODEL_BASE_URL:'https://provider.invalid/v1/'},reserve:async () => ++reserves===1,onResponse:() => responses++,
    fetcher:async (url,{body}) => {
      calls++;
      assert.equal(url,'https://provider.invalid/v1/chat/completions');
      const payload=JSON.parse(JSON.parse(body).messages[1].content);
      assert.deepEqual(payload.candidates,['modal-name-focus']);
      assert.deepEqual(payload.evidence.confirmed,[hypothesis]);
      return new Response(JSON.stringify({choices:[{message:{content:'{"recipe":"modal-name-focus"}'}}]}));
    }});
  const run = (status,confirmed) => runDevelopmentRepair({browser,base:server.url,key:'modal',fixture:'modal.html',
    agent:{status,confirmed,hypotheses:[hypothesis]},provider});
  assert.equal((await run('ok',[])).status,'no-grounded-finding');
  assert.equal((await run('ok',[{...hypothesis,target:'#open-dialog'}])).status,'no-grounded-finding');
  assert.equal((await run('unavailable',[hypothesis])).status,'diagnostic-unavailable');
  assert.deepEqual([reserves,calls,responses],[0,0,0]);
  const result = await run('ok',[hypothesis]);
  assert.equal(result.verified,true,JSON.stringify(result));
  assert.equal(result.taskRecovered,true);
  assert.deepEqual([reserves,calls,responses],[1,1,1]);
  assert.ok(result.baseline.audit.active.some(f => f.source==='collector' && f.check==='dialog-name' && f.target==='#preferences'));
  assert.ok(!result.repaired.audit.active.some(f => f.check==='dialog-name' && f.target==='#preferences'));
  assert.deepEqual(result.newIssues,[]);
});
