import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {serve} from '../scripts/local.mjs';
import {getEvidence} from '../agent/core.mjs';
import {parseRepairRequest} from '../agent/repair-transport.mjs';

const hypothesis = (check,target) => ({check,target,severity:2,evidenceId:'S1',quote:'"name":""'});
const hostedHeaders=Object.fromEntries(JSON.parse(await readFile(new URL('../vercel.json',import.meta.url),'utf8'))
  .headers.find(row=>row.source==='/(.*)').headers.map(({key,value})=>[key.toLowerCase(),value]));

async function setup(t, {hypotheses=[],invalidProposal=false,mode='LIVE_HYPOTHESES_ONLY',onHypothesize,quotaAt,repairPlans=[],failRestore=false}={}) {
  const server=await serve();
  const browser=await chromium.launch().catch(async error=>{await server.close(); throw error;});
  t.after(async()=>{await browser.close(); await server.close();});
  const page=await browser.newPage();
  const calls=[];
  let formLoads=0;
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==new URL(server.url).origin)return route.abort();
    // Serve the built recording as the static host would; loopback does not map .json to a MIME type.
    if(url.pathname==='/live-repair-recording.json') {
      assert.equal(route.request().method(),'GET');
      return route.fulfill({path:'dist/live-repair-recording.json',contentType:'application/json'});
    }
    if(!url.pathname.startsWith('/api/')) {
      if(route.request().resourceType()!=='document')return route.continue();
      if(url.pathname==='/fixtures/form.html' && ++formLoads===3 && failRestore)return route.abort();
      const response=await route.fetch({maxRedirects:0});
      return route.fulfill({response,headers:{...response.headers(),...hostedHeaders}});
    }
    assert.equal(route.request().method(),'POST');
    calls.push({path:url.pathname,body:route.request().postDataJSON(),guided:route.request().headers()['x-fixproof-guided']});
    if(url.pathname==='/api/hypothesize') {
      if(quotaAt==='hypotheses')return route.fulfill({status:429,json:{code:'MODEL_BUDGET_EXHAUSTED'}});
      await onHypothesize?.(page);
      return route.fulfill({json:{mode,hypotheses,steps:[],verified:true}});
    }
    assert.equal(url.pathname,'/api/repair');
    const input=calls.at(-1).body;
    parseRepairRequest(input);
    if(quotaAt==='repair')return route.fulfill({status:429,json:{code:'MODEL_BUDGET_EXHAUSTED'}});
    const {kind,task,evidence}=input;
    const op=(op,target,related=null,value=null)=>({op,target,related,value});
    const label=evidence.nodes.find(n=>n.purposes.includes('label'))?.selector;
    let operations=invalidProposal?[op('dialogize','#unlisted','#unlisted','#unlisted')]:kind==='form'?
      [op('linkLabel',task.field,label),op('markInvalidAndDescribe',task.field,task.error),op('focusFirstInvalidOnSubmit',task.form)]:
      [op('dialogize',task.container,task.opener,task.title)];
    const plan=repairPlans[calls.filter(call=>call.path==='/api/repair').length-1];
    if(plan==='error')return route.fulfill({status:503,json:{code:'MODEL_SCHEMA',budget:[{globalBefore:2,globalAfter:3,ipBefore:2,ipAfter:3}]}});
    if(plan==='no-focus')operations=operations.filter(operation=>operation.op!=='focusFirstInvalidOnSubmit');
    if(plan==='dialog-name-only')operations=[op('setAccessibleName',task.container,task.title)];
    return route.fulfill({json:{mode:'LIVE_REPAIR_PROPOSAL',proposal:{operations},budget:[{globalBefore:1,globalAfter:2,ipBefore:1,ipAfter:2}],verified:true,taskRecovered:true}});
  });
  await page.goto(server.url);
  const press=async name=>{
    const button=page.getByRole('button',{name,exact:true});
    await button.waitFor({timeout:10000});
    await button.focus(); await page.keyboard.press('Enter');
  };
  const status=pattern=>page.getByRole('status').filter({hasText:pattern}).waitFor({timeout:5000});
  const frame=page.frameLocator('#fixture');
  return {page,frame,calls,press,status};
}

async function startForm(flow) {
  const {frame,press,page,status}=flow;
  await status('Fixture ready.');
  await press('Start live keyboard repair');
  await press('Start baseline keyboard check');
  assert.equal(await frame.locator('#email').evaluate(el=>el.ownerDocument.activeElement===el),true);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
}

const result = async page => JSON.parse(await page.locator('#results').textContent());

test('hosted form confirms exact live findings, presents a diff, and verifies trusted correction only after Apply',async t=>{
  const flow=await setup(t,{hypotheses:[hypothesis('field-name','#email'),hypothesis('error-focus','#email'),hypothesis('field-name','#send')]});
  const {page,press,frame,calls,status}=flow;
  await startForm(flow);
  await status(/Review the repair diff/);
  assert.deepEqual(calls.map(x=>x.path),['/api/hypothesize','/api/repair']);
  assert.deepEqual(Object.keys(calls[0].body).sort(),['initial','observations']);
  assert.equal(calls[0].body.observations[0].formMode,'invalid');
  assert.deepEqual(Object.keys(calls[1].body).sort(),['evidence','kind','task']);
  assert.equal(calls[1].body.kind,'form');
  assert.equal(calls[1].body.task.field,'#email');
  assert.ok(calls[1].body.evidence && JSON.stringify(calls[1].body.evidence).length<8000);
  const before=await result(page);
  assert.equal(before.verified,false);
  assert.equal(before.taskRecovered,false);
  assert.ok(before.confirmedFindings.some(x=>x.check==='field-name' && x.target==='#email'));
  assert.ok(before.confirmedFindings.every(x=>x.target==='#email'));
  assert.ok(await page.locator('#repair-diff').textContent());
  assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),0);
  assert.equal(await page.locator('#repair-diff-heading').evaluate(el=>document.activeElement===el),true);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#apply-proposal').evaluate(el=>document.activeElement===el),true);
  await page.keyboard.press('Enter');
  await press('Start repaired keyboard check');
  await frame.locator('#email').evaluate(input=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));
  assert.equal((await result(page)).taskRecovered,false);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await status(/correct the address/i);
  assert.equal(await frame.locator('#email').getAttribute('aria-invalid'),'true');
  assert.equal((await result(page)).verified,false);
  await page.keyboard.insertText('test@example.invalid');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await status(/Verified.*task recovered/i);
  assert.equal((await result(page)).verified,true);
  assert.equal((await result(page)).taskRecovered,true);
  await press('Reset live repair');
  await status('Fixture ready.');
  assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),0);
  assert.equal(await page.locator('#results').textContent(),'');
});

test('hosted modal reopens by keyboard, verifies both Tab wraps, and returns focus',async t=>{
  const {page,press,frame,calls,status}=await setup(t,{hypotheses:[hypothesis('dialog-name','#preferences')]});
  await status('Fixture ready.');
  await page.getByLabel('Synthetic fixture').selectOption('modal');
  await press('Load fixture');
  await status('Fixture ready.');
  await press('Start live keyboard repair');
  await press('Start baseline keyboard check');
  await page.keyboard.press('Enter');
  await status(/Review the repair diff/);
  const observation=getEvidence(calls[0].body).find(row=>row.action==='Enter');
  assert.equal(observation?.dialog?.target,'#preferences','the live model input must identify the opened dialog');
  assert.equal(observation.focus.after,'#open-dialog');
  assert.equal(calls[1].body.kind,'modal');
  assert.equal(calls[1].body.task.container,'#preferences');
  assert.deepEqual((await result(page)).confirmedFindings,[{check:'dialog-name',target:'#preferences'}]);
  assert.equal(await frame.getByRole('dialog',{name:'Preferences'}).count(),0);
  await press('Apply proposed repair');
  await press('Start repaired keyboard check');
  assert.equal(await frame.getByRole('dialog',{name:'Preferences'}).count(),1);
  await status(/press Escape/i);
  await page.keyboard.press('Escape');
  await status(/press Enter to open/i);
  await page.keyboard.press('Enter');
  await status(/Shift\+Tab/i);
  const focus=id=>frame.locator(`#${id}`).evaluate(el=>el.ownerDocument.activeElement===el);
  assert.equal(await focus('first-dialog'),true);
  await page.keyboard.press('Shift+Tab');
  await status(/forward wrap/i);
  assert.equal(await focus('close-dialog'),true);
  await page.keyboard.press('Tab');
  await status(/now close/i);
  assert.equal(await focus('first-dialog'),true);
  assert.equal((await result(page)).taskRecovered,false);
  await page.keyboard.press('Escape');
  await status(/Verified.*task recovered/i).catch(async error=>{
    throw new Error(`${await page.getByRole('status').textContent()}: ${JSON.stringify(await result(page))}`,{cause:error});
  });
  const repaired=await result(page);
  assert.equal(repaired.verified,true);
  assert.equal(repaired.taskRecovered,true);
  assert.deepEqual(repaired.proof.verifiedPairs.map(x=>x.check).sort(),['dialog-entry','dialog-name','dialog-return','dialog-trap']);
  assert.equal(await focus('open-dialog'),true,'retain the repaired dialog’s keyboard return focus');
});

test('live hypotheses cannot authorize repair when the freshly checked target no longer matches',async t=>{
  const flow=await setup(t,{hypotheses:[hypothesis('field-name','#email'),hypothesis('field-name','#send')],onHypothesize:async page=>{
    await page.frameLocator('#fixture').locator('#email').evaluate(el=>el.setAttribute('aria-label','Email address'));
  }});
  await startForm(flow);
  await flow.status(/No live hypothesis matched/);
  assert.deepEqual(flow.calls.map(c=>c.path),['/api/hypothesize']);
  assert.deepEqual((await result(flow.page)).confirmedFindings,[]);
  assert.equal(await flow.page.getByRole('button',{name:'Apply proposed repair'}).count(),0);
});

test('a replay never requests a live repair or verifies the current fixture',async t=>{
  const flow=await setup(t,{mode:'REPLAY',hypotheses:[hypothesis('field-name','#email')]});
  await startForm(flow);
  await flow.status(/REPLAY.*Nothing was verified/);
  assert.deepEqual(flow.calls.map(c=>c.path),['/api/hypothesize']);
  const payload=await result(flow.page);
  assert.equal(payload.mode,'REPLAY');
  assert.equal(payload.currentFixtureVerified,false);
  assert.equal(payload.verified,false);
  assert.equal(payload.taskRecovered,false);
  assert.equal(await flow.frame.getByRole('textbox',{name:'Email address'}).count(),0);
});

const datedReplay=/REPLAY.*2026-12-04.*development pages only.*not a new run.*Nothing was verified or applied/i;

test('repair quota shows a dated development-only replay banner and offers no edit',async t=>{
  const flow=await setup(t,{hypotheses:[hypothesis('field-name','#email')],quotaAt:'repair'});
  await startForm(flow);
  await flow.status(/REPLAY/);
  assert.match(await flow.page.getByRole('status').textContent(),datedReplay);
  assert.deepEqual(flow.calls.map(c=>c.path),['/api/hypothesize','/api/repair']);
  assert.equal(await flow.page.getByRole('button',{name:'Apply proposed repair'}).count(),0);
  const payload=await result(flow.page);
  assert.equal(payload.recorded.replay.scope,'development-pages-only');
  assert.equal(payload.currentFixtureVerified,false);
  assert.equal(payload.taskRecovered,false);
});

test('hypothesis quota shows the dated replay banner without requesting repair',async t=>{
  const flow=await setup(t,{quotaAt:'hypotheses'});
  await startForm(flow);
  await flow.status(/REPLAY/);
  assert.match(await flow.page.getByRole('status').textContent(),datedReplay);
  assert.deepEqual(flow.calls.map(c=>c.path),['/api/hypothesize']);
});

test('an ungrounded repair selector is never offered for application',async t=>{
  const flow=await setup(t,{invalidProposal:true,hypotheses:[hypothesis('field-name','#email')]});
  await startForm(flow);
  await flow.status(/No edit was applied/);
  assert.equal(await flow.page.getByRole('button',{name:'Apply proposed repair'}).count(),0);
  assert.equal(await flow.frame.getByRole('textbox',{name:'Email address'}).count(),0);
  assert.equal((await result(flow.page)).verified,false);
});

test('Apply refuses a replacement of the reviewed DOM target',async t=>{
  const flow=await setup(t,{hypotheses:[hypothesis('field-name','#email')]});
  await startForm(flow);
  await flow.status(/Review the repair diff/);
  await flow.frame.locator('#email').evaluate(el=>el.replaceWith(el.cloneNode()));
  await flow.press('Apply proposed repair');
  await flow.status(/could not be applied|changed after review/);
  assert.equal(await flow.frame.locator('label[for="email"]').count(),0);
  assert.equal((await result(flow.page)).taskRecovered,false);
});

async function submitBrokenRepair(flow) {
  const {page,press,status}=flow;
  await startForm(flow);
  await status(/Review the repair diff/);
  const firstDiff=await page.locator('#repair-diff').textContent();
  await press('Apply proposed repair');
  await press('Start repaired keyboard check');
  await page.keyboard.insertText('not-an-address');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  return firstDiff;
}

async function failFirstFormAttempt(flow,{beforeRetryBaseline}={}) {
  const {page,frame,status,calls}=flow;
  const firstDiff=await submitBrokenRepair(flow);
  await status(/original fixture.*restored/i);
  await frame.locator('#email').waitFor();
  assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),0);
  assert.equal(await frame.locator('#email-error').isHidden(),true);
  const retry=page.getByRole('button',{name:'Retry repair once',exact:true});
  assert.equal(await retry.evaluate(el=>document.activeElement===el),true);
  assert.equal(calls.length,2,'no automatic retry after verification failure');
  const rejected=await result(page);
  assert.equal(rejected.mode,'LIVE_REPAIR_NOT_VERIFIED');
  assert.equal(rejected.verified,false);
  assert.equal(rejected.taskRecovered,false);
  const [attempt]=rejected.attempts;
  assert.equal(attempt.diff,firstDiff);
  assert.equal(attempt.proposal.operations.length,2);
  assert.equal(attempt.rollback,'restored');
  assert.deepEqual(attempt.failure,{reason:'FORM_FOCUS_NOT_RESTORED',remaining:[{check:'invalid-state',target:'#email'}]},JSON.stringify(rejected.confirmedFindings));
  const audit=page.getByRole('region',{name:'Repair attempt history'});
  assert.equal(await audit.getByRole('heading',{name:'Attempt 1',exact:true}).isVisible(),true);
  assert.match(await audit.textContent(),/FORM_FOCUS_NOT_RESTORED/);
  await page.keyboard.press('Enter');
  await status(/Retry baseline/i);
  assert.equal(await retry.count(),0);
  assert.equal(calls.length,2,'retry must first reproduce the baseline on the fresh fixture');
  assert.equal(await frame.locator('#email').evaluate(el=>el.ownerDocument.activeElement===el && el.value===''),true);
  await beforeRetryBaseline?.(frame);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  return firstDiff;
}

const retryHypotheses=[hypothesis('field-name','#email'),hypothesis('invalid-state','#email'),hypothesis('invalid-state','#send')];

test('hosted keyboard retry reviews a second proposal and verifies only after explicit Apply and trusted correction',async t=>{
  const flow=await setup(t,{hypotheses:retryHypotheses,repairPlans:['no-focus']});
  const {page,frame,press,status,calls}=flow;
  const firstDiff=await failFirstFormAttempt(flow);
  await status(/Review the repair diff/);
  assert.deepEqual(calls.map(({path,guided})=>[path,guided]),[['/api/hypothesize','1'],['/api/repair',undefined],['/api/repair',undefined]]);
  const {feedback,...base}=calls[2].body;
  assert.deepEqual(base,calls[1].body,'the exact original task and admitted evidence are required');
  assert.deepEqual(feedback,{reason:'FORM_FOCUS_NOT_RESTORED',remaining:[{check:'invalid-state',target:'#email'}]});
  assert.doesNotMatch(JSON.stringify(calls[2].body),/not-an-address/);
  assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),0);
  assert.equal(await page.locator('#repair-diff-heading').evaluate(el=>document.activeElement===el),true);
  const secondDiff=await page.locator('#repair-diff').textContent();
  assert.notEqual(firstDiff,secondDiff);
  assert.match(secondDiff,/focusFirstInvalidOnSubmit/);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#apply-proposal').evaluate(el=>document.activeElement===el),true);
  await page.keyboard.press('Enter');
  await press('Start repaired keyboard check');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await status(/correct the address/i);
  assert.equal((await result(page)).verified,false);
  await page.keyboard.insertText('test@example.invalid');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await status(/Verified.*task recovered/i);
  const finished=await result(page);
  assert.equal(finished.verified,true);
  assert.equal(finished.attempts.length,2);
  assert.equal(finished.attempts[0].diff,firstDiff);
  assert.equal(finished.attempts[1].diff,secondDiff);
  assert.equal(finished.attempts[1].verified,true);
  assert.equal(calls.length,3);
});

test('hosted keyboard retry rolls back a second failed verification without offering a third attempt',async t=>{
  const flow=await setup(t,{hypotheses:retryHypotheses,repairPlans:['no-focus','no-focus']});
  const {page,frame,press,status,calls}=flow;
  await failFirstFormAttempt(flow);
  await status(/Review the repair diff/);
  await press('Apply proposed repair');
  await press('Start repaired keyboard check');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await status(/original fixture.*restored.*no further retry/i);
  assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Retry repair once'}).count(),0);
  assert.equal(await page.locator('#reset-live').evaluate(el=>document.activeElement===el),true);
  const rejected=await result(page);
  assert.equal(rejected.verified,false);
  assert.deepEqual(rejected.attempts.map(attempt=>attempt.rollback),['restored','restored']);
  assert.equal(calls.length,3);
});

test('hosted keyboard retry consumes the only retry on API failure and keeps the first audit',async t=>{
  const flow=await setup(t,{hypotheses:retryHypotheses,repairPlans:['no-focus','error']});
  const {page,frame,status,calls}=flow;
  await failFirstFormAttempt(flow);
  await status(/proposal unavailable.*no edit/i);
  assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Retry repair once'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Apply proposed repair'}).count(),0);
  assert.equal(await page.locator('#reset-live').evaluate(el=>document.activeElement===el),true);
  const rejected=await result(page);
  assert.equal(rejected.verified,false);
  assert.equal(rejected.attempts.length,2);
  assert.equal(rejected.attempts[0].rollback,'restored');
  assert.equal(rejected.attempts[1].failure.reason,'MODEL_SCHEMA');
  assert.deepEqual(rejected.attempts[1].budget,[{globalBefore:2,globalAfter:3,ipBefore:2,ipAfter:3}]);
  assert.equal(calls.length,3);
});

test('hosted retry stops before dispatch when fresh evidence no longer matches exactly',async t=>{
  const flow=await setup(t,{hypotheses:retryHypotheses,repairPlans:['no-focus']});
  await failFirstFormAttempt(flow,{beforeRetryBaseline:frame=>frame.locator('#send').evaluate(el=>{el.textContent='Send again';})});
  await flow.status(/retry evidence or target changed.*no repair was requested/i);
  assert.equal(await flow.page.getByRole('button',{name:'Retry repair once'}).count(),0);
  assert.equal(await flow.page.getByRole('button',{name:'Apply proposed repair'}).count(),0);
  assert.equal((await result(flow.page)).attempts[1].failure.reason,'RETRY_EVIDENCE_CHANGED');
  assert.equal(flow.calls.length,2);
});

test('hosted failed verification does not offer retry if restoration cannot be confirmed',async t=>{
  const flow=await setup(t,{hypotheses:retryHypotheses,repairPlans:['no-focus'],failRestore:true});
  await submitBrokenRepair(flow);
  await flow.status(/rollback could not be confirmed.*no retry/i);
  assert.equal(await flow.page.getByRole('button',{name:'Retry repair once'}).count(),0);
  assert.equal((await result(flow.page)).attempts[0].rollback,'not confirmed');
  assert.equal(flow.calls.length,2);
});

test('hosted dialog retry reopens the original baseline and preserves the full keyboard verification sequence',async t=>{
  const {page,frame,press,status,calls}=await setup(t,{hypotheses:[hypothesis('dialog-name','#preferences')],repairPlans:['dialog-name-only']});
  await status('Fixture ready.');
  await page.getByLabel('Synthetic fixture').selectOption('modal');
  await press('Load fixture');
  await status('Fixture ready.');
  await press('Start live keyboard repair');
  await press('Start baseline keyboard check');
  await page.keyboard.press('Enter');
  await status(/Review the repair diff for attempt 1/);
  await press('Apply proposed repair');
  await press('Start repaired keyboard check');
  await page.keyboard.press('Escape');
  await status(/original fixture.*restored/i);
  assert.equal(await frame.locator('#preferences').isHidden(),true);
  assert.equal(await frame.locator('#preferences').getAttribute('aria-labelledby'),null);
  assert.equal((await result(page)).attempts[0].failure.reason,'DIALOG_FOCUS_SEQUENCE_FAILED');
  await page.keyboard.press('Enter'); // Retry repair once has focus.
  await status(/Retry baseline/i);
  await page.keyboard.press('Enter'); // Open the original fixture's dialog.
  await status(/Review the repair diff for attempt 2/);
  assert.equal(await frame.getByRole('dialog',{name:'Preferences'}).count(),0);
  await press('Apply proposed repair');
  await press('Start repaired keyboard check');
  await page.keyboard.press('Escape');
  await status(/press Enter to open/i);
  await page.keyboard.press('Enter');
  await status(/Shift\+Tab/i);
  await page.keyboard.press('Shift+Tab');
  await status(/forward wrap/i);
  await page.keyboard.press('Tab');
  await status(/now close/i);
  await page.keyboard.press('Escape');
  await status(/Verified.*task recovered/i);
  assert.deepEqual((await result(page)).attempts.map(row=>row.verified),[false,true]);
  assert.equal(await frame.locator('#open-dialog').evaluate(el=>el.ownerDocument.activeElement===el),true);
  assert.equal(calls.length,3);
});
