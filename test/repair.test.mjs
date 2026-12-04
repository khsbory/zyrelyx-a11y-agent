import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { localProvider } from '../agent/local-provider.mjs';
import { serve } from '../scripts/local.mjs';
import { localRepairProvider } from '../scripts/repair-provider.mjs';
import { runRepair as repair } from '../scripts/repair.mjs';

const fixtures='fixtures/repair';
async function exercise(t, fixture, operation, directory=fixtures) {
  const lease=await serve({fixtures:directory,documents:[fixture]});
  t.after(()=>lease.close());
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  await operation(browser,lease.url);
}

async function scratch(t) {
  const root=process.env.LOCALAPPDATA?resolve(process.env.LOCALAPPDATA,'hermes','cache','scratch'):process.env.TMPDIR||tmpdir();
  await mkdir(root,{recursive:true});
  const stage=await mkdtemp(resolve(root,'fixproof-repair-test-'));
  return {stage,cleanup:()=>t.after(()=>rm(stage,{recursive:true,force:true,maxRetries:3}))};
}


test('a selected form attribute recovers the keyboard task in an isolated page',async t=>{
  const fixture='contact.html';
  const original=await readFile(`${fixtures}/${fixture}`,'utf8');
  await exercise(t,fixture,async (browser,base)=>{
    const result=await repair({browser,base,fixture,provider:async ({evidence})=>{
      assert.equal(evidence.target,'#reply-address');
      assert.equal(evidence.beforeName,null);
      assert.ok(evidence.labelSources.some(row=>row.text==='Reply email'));
      return JSON.stringify({edits:[{target:'#reply-address',attribute:'aria-label',value:'Reply email'}]});
    }});
    assert.equal(result.taskRecovered,true);
    assert.equal(result.verified,true);
    assert.equal(result.before.reason,'field-name');
    assert.equal(result.after.receipt,'Contact saved in practice.');
    assert.equal(result.restored.reason,'field-name');
    assert.match(result.diff,/^\+.*"aria-label":"Reply email"/m);
    assert.equal(await readFile(`${fixtures}/${fixture}`,'utf8'),original);
  });
});

test('a selected heading reference recovers the dialog keyboard task',async t=>{
  const fixture='preferences.html';
  await exercise(t,fixture,async (browser,base)=>{
    const context=await browser.newContext();
    try {
      const page=await context.newPage();
      await page.goto(`${base}__fixtures/${fixture}`);
      await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
      assert.equal(await page.getByRole('dialog',{name:'',exact:true}).count(),1);
      assert.equal(await page.locator(':focus').getAttribute('id'),'keep-options');
    } finally { await context.close(); }
    let providerCalled=false;
    const result=await repair({browser,base,fixture,provider:async ({evidence})=>{
      providerCalled=true;
      assert.deepEqual(evidence.labelSources,[{id:'pane-title',text:'Reading options'}]);
      return JSON.stringify({edits:[{target:evidence.target,attribute:'aria-labelledby',value:'pane-title'}]});
    }});
    assert.equal(result.taskRecovered,true);
    assert.equal(providerCalled,true);
    assert.equal(result.before.reason,'dialog-name');
    assert.equal(result.after.closed,true);
    assert.equal(result.after.returned,true);
    assert.equal(result.after.receipt,'Continued after reviewing options.');
    assert.equal(result.restored.reason,'dialog-name');
    assert.match(result.diff,/^\+.*"aria-labelledby":"pane-title"/m);
  });
});

const exec=promisify(execFile);
const cleanEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^FIXPROOF_MODEL_/i.test(key)));
async function auditRows(t,stdout) {
  const pathname=/^JSONL (.+)\r?$/m.exec(stdout)?.[1]?.trim();
  assert.ok(pathname && /^eval-development-[0-9a-f-]+\.jsonl$/.test(pathname.split(/[\\/]/).at(-1)) && resolve(pathname)===resolve('evidence',pathname.split(/[\\/]/).at(-1)),'own development audit path');
  t.after(()=>unlink(pathname));
  return (await readFile(pathname,'utf8')).trim().split('\n').map(JSON.parse);
}

test('LOCAL mock CLI labels synthetic repair and never attributes it to a live provider',async t=>{
  const {stdout}=await exec(process.execPath,['scripts/eval.mjs','--repair','mock'],{timeout:120000,env:cleanEnv()});
  const rows=await auditRows(t,stdout);
  assert.equal(rows[0].mockBenchmarkEligible,false);
  assert.deepEqual(rows.filter(row=>row.type==='page').map(row=>row.key),['form','modal','controls','alerts','control']);
  assert.ok(rows.filter(row=>row.type==='page').every(row=>row.repair.providerResponses.length===0));
  assert.equal(rows.at(-1).repairTotals.providerResponses,0);
  assert.equal(rows.at(-1).status,'ok');
});

test('LOCAL live-mode CLI preserves the offline transport receipts and exact choices',async t=>{
  const {stage,cleanup}=await scratch(t);
  try {
    const preload=`globalThis.fetch=async(url,options)=>{
      if(url!=='https://model.invalid/v1/chat/completions')throw new Error('OFFLINE_ONLY');
      const body=JSON.parse(options.body);
      const kind=body.response_format.json_schema.name;
      const payload=JSON.parse(body.messages[1].content);
      let result;
      if(kind==='fixproof_repair') {
        const task=payload.evidence.task ?? payload.task;
        if(!task||!body.response_format.json_schema.schema.properties.operations||Object.hasOwn(payload,'candidates')) throw new Error('REPAIR_SCHEMA');
        const op=(op,target,related=null,value=null)=>({op,target,related,value});
        result={operations:task.field ? [op('linkLabel',task.field,payload.evidence.nodes.find(n=>n.purposes.includes('label')).selector),
          op('markInvalidAndDescribe',task.field,task.error),op('focusFirstInvalidOnSubmit',task.form)] : [op('dialogize',task.container,task.opener,task.title)]};
      }
      else if(kind==='fixproof_hypotheses') {
        const row=payload.evidence.find(x=>x.vector?.name===''&&['#email','#preferences'].includes(x.target));
        result={steps:[],hypotheses:row?[{check:row.target==='#email'?'field-name':'dialog-name',target:row.target,severity:2,evidenceId:row.id,quote:JSON.stringify({name:''}).slice(1,-1)}]:[]};
      } else throw new Error('WRONG_SCHEMA');
      const content=JSON.stringify(result);
      return new Response(JSON.stringify({model:'offline-cli-double',choices:[{message:{content}}]}));
    };`;
    const cache=resolve(stage,'hermes','cache','scratch');
    const env={...cleanEnv(),LOCALAPPDATA:stage,PLAYWRIGHT_BROWSERS_PATH:dirname(dirname(dirname(chromium.executablePath()))),
      FIXPROOF_MODEL_API_KEY:'synthetic',FIXPROOF_MODEL_ID:'synthetic',FIXPROOF_DAILY_CALL_LIMIT:'7',FIXPROOF_MODEL_BASE_URL:'https://model.invalid/v1/'};
    await assert.rejects(exec(process.execPath,['scripts/eval.mjs','--repair','live'],{timeout:10000,env:cleanEnv()}),/MODEL_KEY_REQUIRED/);
    await assert.rejects(exec(process.execPath,['scripts/eval.mjs','--fixtures','no-such-root','--manifest','no-such-file','--out','no-such-output.jsonl','--repair','live'],{timeout:10000,env:cleanEnv()}),/EXTERNAL_REPAIR_REQUIRES_LIVE_DIAGNOSIS/);
    const {stdout}=await exec(process.execPath,['--import',`data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`,'scripts/eval.mjs','--repair','live'],{timeout:120000,env});
    const rows=await auditRows(t,stdout);
    const repairs=rows.filter(row=>row.type==='page'&&['form','modal'].includes(row.key)).map(row=>row.repair);
    assert.equal(repairs.length,2);
    assert.ok(repairs.every(row=>row.taskRecovered&&row.providerResponses.length===1&&row.providerResponses[0].model==='offline-cli-double'));
    assert.match(repairs[0].diff,/Email address/);
    assert.match(repairs[1].diff,/dialog-title/);
    assert.deepEqual(rows.at(-1).repairTotals,{expected:2,recorded:2,verified:2,taskRecovered:2,providerResponses:2,
      confirmedPairs:2,pairStatuses:{verified:2},reasons:{REPAIR_VERIFIED:2}});
    const budget=resolve(cache,'fixproof-model-budget');
    const [day]=await readdir(budget);
    assert.deepEqual((await readdir(resolve(budget,day))).sort(),Array.from({length:7},(_,i)=>`${i+1}.slot`));
  } finally { cleanup(); }
});

test('repair provider uses the shared request budget and records the actual schema response',async t=>{
  const {stage,cleanup}=await scratch(t);
  const env={FIXPROOF_MODEL_API_KEY:'synthetic',FIXPROOF_MODEL_ID:'synthetic',FIXPROOF_DAILY_CALL_LIMIT:'2',FIXPROOF_MODEL_BASE_URL:'https://model.invalid/v1/'};
  const requests=[],receipts=[];
  const fetch=globalThis.fetch;
  const readSlots=async()=>{
    const budget=resolve(stage,'fixproof-model-budget');
    const [day]=await readdir(budget);
    return (await readdir(resolve(budget,day))).sort();
  };
  globalThis.fetch=async (url,options)=>{
    const body=JSON.parse(options.body);
    requests.push({url,body,slots:await readSlots()});
    const {name}=body.response_format.json_schema;
    const parsed=JSON.parse(body.messages[1].content);
    const content=name==='fixproof_repair'?{edits:[{target:parsed.target,attribute:'aria-label',value:parsed.labelSources[0].text}]}:{hypotheses:[],steps:[]};
    return new Response(JSON.stringify({model:'offline-double',choices:[{message:{content:JSON.stringify(content)}}]}));
  };
  try {
    const analyzer=localProvider(stage,env);
    await analyzer({evidence:[],rubric:'synthetic rubric'});
    await exercise(t,'contact.html',async (browser,base)=>{
      const provider=localRepairProvider(stage,env,row=>receipts.push(row));
      const result=await repair({browser,base,fixture:'contact.html',provider});
      assert.equal(requests[1].body.response_format.json_schema.name,'fixproof_repair');
      assert.ok(requests[1].body.response_format.json_schema.schema.properties.edits);
      assert.match(requests[1].body.messages[0].content,/Select at most one accessible-name edit/);
      assert.doesNotMatch(JSON.stringify(requests[1].body),/reader@example|Contact saved in practice|<input/);
      assert.equal(result.taskRecovered,true);
      await assert.rejects(analyzer({evidence:[],rubric:''}),/MODEL_BUDGET_EXHAUSTED/);
    });
    assert.deepEqual(requests.map(r=>r.slots),[['1.slot'],['1.slot','2.slot']]);
    assert.ok(requests.every(r=>r.url==='https://model.invalid/v1/chat/completions'));
    assert.equal(receipts.length,1);
    assert.equal(receipts[0].model,'offline-double');
    assert.equal(receipts[0].status,200);
  } finally {
    globalThis.fetch=fetch;
    cleanup();
  }
});

test('a DOM repair that breaks keyboard completion retains failed evidence and isolates it',async t=>{
  const fixture='contact.html';
  const {stage,cleanup}=await scratch(t);
  try {
    const source=await readFile(`${fixtures}/${fixture}`,'utf8');
    // An unrelated application regression, only in the attempt context.
    await writeFile(resolve(stage,fixture),source.replace('</script>',`
      new MutationObserver(() => {
        if (field.hasAttribute('aria-label')) document.getElementById('save-contact').disabled = true;
      }).observe(field,{attributes:true,attributeFilter:['aria-label']});
    </script>`),{flag:'wx'});
    await exercise(t,fixture,async(browser,base)=>{
      const result=await repair({browser,base,fixture,provider:async()=>'{"edits":[{"target":"#reply-address","attribute":"aria-label","value":"Reply email"}]}'});
      assert.equal(result.status,'verification-failed');
      assert.match(result.diff,/^\+.*"aria-label":"Reply email"/m);
      assert.equal(result.taskRecovered,false);
      assert.equal(result.after.reason,'submit-unreachable');
      assert.equal(result.isolated,true);
      assert.deepEqual(result.before,result.restored);
    },stage);
  } finally { cleanup(); }
});

test('an attribute removed during the completed form task is not verified',async t=>{
  const fixture='contact.html';
  const {stage,cleanup}=await scratch(t);
  try {
    const source=await readFile(`${fixtures}/${fixture}`,'utf8');
    await writeFile(resolve(stage,fixture),source.replace('error.hidden = true;',"field.removeAttribute('aria-label'); error.hidden = true;"),{flag:'wx'});
    await exercise(t,fixture,async(browser,base)=>{
      const result=await repair({browser,base,fixture,provider:async()=>'{"edits":[{"target":"#reply-address","attribute":"aria-label","value":"Reply email"}]}'});
      assert.equal(result.after.passed,true);
      assert.equal(result.taskRecovered,false);
      assert.equal(result.retained,false);
    },stage);
  } finally { cleanup(); }
});

test('out-of-scope or ungrounded proposals never produce an applied diff',async t=>{
  await exercise(t,'contact.html',async(browser,base)=>{
    const valid={target:'#reply-address',attribute:'aria-label',value:'Reply email'};
    for(const edits of [
      [{...valid,target:'#save-contact'}],
      [{...valid,attribute:'onclick'}],
      [{...valid,value:'<b>Reply email</b>'}],
      [{...valid,value:'Wrong name'}],
      [{...valid,attribute:'aria-labelledby',value:'some-other-id'}],
      [{...valid,rawHTML:'not allowed'}],
      [valid,valid],
    ]){
      const result=await repair({browser,base,fixture:'contact.html',provider:async()=>JSON.stringify({edits})});
      assert.equal(result.status,'rejected');
      assert.equal(result.error,'REPAIR_PROPOSAL_DENIED');
      assert.equal(result.taskRecovered,false);
      assert.equal(Object.hasOwn(result,'diff'),false);
    }
    const abstention=await repair({browser,base,fixture:'contact.html',provider:async()=>'{"edits":[]}'});
    assert.equal(abstention.status,'abstained');
    assert.equal(abstention.taskRecovered,false);
  });
});
