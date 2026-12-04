import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {runFixture} from './scenarios.mjs';
import {serve} from './local.mjs';
import {mockProvider,runAgent} from '../agent/core.mjs';
import {localProvider} from '../agent/local-provider.mjs';

const args=process.argv.slice(2);
if(args.length>1||(args.length===1&&args[0]!=='--live'))throw new Error('USAGE: node scripts/task-proof.mjs [--live]');
const live=args.length===1;
const cache=process.env.LOCALAPPDATA?resolve(process.env.LOCALAPPDATA,'hermes','cache','scratch'):resolve('evidence');
const liveResponses=[];
const provider=live?localProvider(cache,process.env,receipt=>liveResponses.push(receipt)):mockProvider;
const rubric=await readFile('RUBRIC.md','utf8');
const fixture='proof-form.html';
const target='#contact-email';
const opts={fixture,external:false};
const source=await readFile(`fixtures/${fixture}`,'utf8');
const server=await serve();
const key=o=>JSON.stringify([o.check,o.target]);
async function keyboardTask(browser,base,patch){
  const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
  try {
    const page=await context.newPage();
    const allowed=new Set(['/fixtures/proof-form.html','/fixtures/proof-form.js']);
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      return route.request().method()==='GET' && url.origin===new URL(base).origin && allowed.has(url.pathname)?route.continue():route.abort();
    });
    await page.goto(`${base}fixtures/${fixture}`);
    if(patch)await applyPatch(page,patch);
    const trace=[];
    const press=async k=>{await page.keyboard.press(k);trace.push({key:k,focus:await page.evaluate(()=>document.activeElement?.id||document.activeElement?.tagName)});};
    await press('Tab'); await press('Tab'); await press('Enter');
    const invalidFocus=await page.evaluate(()=>document.activeElement?.id);
    const invalidNamed=await page.getByRole('textbox',{name:'Contact email',exact:true}).count()===1;
    const errorExposed=await page.locator(target).getAttribute('aria-invalid')==='true';
    if(invalidFocus!=='contact-email'||!invalidNamed||!errorExposed)return {passed:false,reason:'invalid-field-not-identified-by-name-and-focus',trace};
    await page.keyboard.type('reader@example.test');
    trace.push({key:'type synthetic email',focus:invalidFocus});
    await press('Tab'); await press('Enter');
    const receipt=await page.locator('#receipt').textContent();
    return {passed:receipt==='Contact request accepted in this synthetic fixture.',trace,receipt};
  } finally {await context.close();}
}
async function applyPatch(frame,p){
  await frame.evaluate(({target,label})=>{
    const element=document.querySelector(target);
    if(!element?.matches('input[type=email]')||element.hasAttribute('aria-label')||element.hasAttribute('aria-labelledby')||element.previousElementSibling?.textContent.trim()!==label)throw new Error('PATCH_PRECONDITION');
    element.setAttribute('aria-label',label);
  },p);
}
const makeDiff=(original,label)=>{
  const rows=original.split(/\r?\n/);
  const match=rows.map((line,i)=>[line,i]).filter(([line])=>/^<input id="contact-email" .*?>$/.test(line));
  assert.equal(match.length,1);
  const [old,i]=match[0];
  const next=old.slice(0,-1)+` aria-label="${label.replaceAll('&','&amp;').replaceAll('"','&quot;')}">`;
  return [`--- a/fixtures/${fixture}`,`+++ b/fixtures/${fixture}`,`@@ -${i},3 +${i},3 @@`,` ${rows[i-1]}`,`-${old}`,`+${next}`,` ${rows[i+1]}`,''].join('\n');
};
try {
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage();
    const before=await runFixture(page,server.url,'proof-form',opts);
    let evidenceAfterProbe;
    const report=await runAgent({raw:before,rubric,provider,reprobe:async({steps})=>{
      evidenceAfterProbe=await runFixture(page,server.url,'proof-form',{...opts,requested:steps});
      return evidenceAfterProbe.findings;
    }});
    if(report.status!=='ok')throw new Error(report.errors?.at(-1)??'AGENT_UNAVAILABLE');
    const hypothesis=report.confirmed.find(f=>f.target===target&&f.check==='field-name');
    if(!hypothesis)throw new Error('SUPPORTED_HYPOTHESIS_NOT_CONFIRMED');
    // This proof adapter is for this declared task only. Label text is read from the fixture,
    // not supplied by the mock, live model, answer key or validation assertions.
    await page.goto(`${server.url}fixtures/${fixture}`);
    const label=await page.locator(target).evaluate(e=>e.previousElementSibling?.textContent.trim());
    if(!label||label.length>80||/[<>\r\n]/.test(label))throw new Error('INVALID_VISIBLE_LABEL');
    const patch={target,label};
    const after=await runFixture(page,server.url,'proof-form',{...opts,requested:report.steps,prepare:frame=>applyPatch(frame,patch)});
    const keyboardBefore=await keyboardTask(browser,server.url);
    const keyboardAfter=await keyboardTask(browser,server.url,patch);
    const baseline=new Set(evidenceAfterProbe.findings.map(key));
    const newFindings=after.findings.filter(x=>!baseline.has(key(x)));
    const sameDefectGone=!after.findings.some(x=>key(x)===key(hypothesis))&&after.initial[target]?.name===label;
    const verified=sameDefectGone&&newFindings.length===0&&keyboardAfter.passed;
    const expectedBaselineFailure=keyboardBefore.reason==='invalid-field-not-identified-by-name-and-focus' && keyboardBefore.trace.at(-1)?.focus==='contact-email' && evidenceAfterProbe.initial[target]?.name==='';
    const taskRecovered=verified&&expectedBaselineFailure;
    const audit={mode:live?'LIVE':'MOCK',liveResponses,benchmarkEligible:false,hypothesis,steps:report.steps,verified,taskRecovered,sameDefectGone,newFindings,keyboardBefore,keyboardAfter,
      beforeVector:evidenceAfterProbe.initial[target],afterVector:after.initial[target],diff:makeDiff(source,label)};
    await mkdir('evidence',{recursive:true});
    const name=`evidence/task-proof-${audit.mode.toLowerCase()}-${randomUUID()}.jsonl`;
    await writeFile(name,JSON.stringify(audit)+'\n',{flag:'wx'});
    console.log(JSON.stringify(audit));console.log(`JSONL ${name}`);
    if(!verified||!taskRecovered||(live&&!liveResponses.length))process.exitCode=1;
  } finally {await browser.close();}
} finally {await server.close();}
