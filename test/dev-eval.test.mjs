import assert from 'node:assert/strict';
import test from 'node:test';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { creditDevelopmentRepair, runRepair } from '../scripts/repair-runtime.mjs';
import { serve } from '../scripts/local.mjs';

test('generic verification credits only the independently grounded pair, not a task',()=>{
  const finding={check:'expanded-state',target:'#toggle'};
  const other={check:'control-activation',target:'#toggle'};
  const agent={confirmed:[{...finding},{...other}]};
  assert.deepEqual(creditDevelopmentRepair(agent,{verified:true,taskRecovered:'n/a',
    grounded:[finding],verifiedPairs:[finding,other]}),[finding]);
  assert.equal(agent.confirmed[0].verified,true);
  assert.equal(agent.confirmed[0].taskRecovered,false);
  assert.equal(agent.confirmed[1].verified,undefined);
});

test('a control with no confirmed findings does not open a repair context',async()=>{
  const repair=await runRepair({raw:{findings:[]},agent:{status:'ok',confirmed:[]}});
  assert.equal(repair.status,'not-applicable');
  assert.equal(repair.reason,'NO_CONFIRMED_FINDINGS');
  assert.deepEqual(repair.pairStatuses,[]);
});

test('an uncorroborated confirmation has a pair reason and does not call a provider',async()=>{
  const finding={check:'control-name',target:'#button'};
  const repair=await runRepair({raw:{findings:[]},agent:{status:'ok',confirmed:[finding]}});
  assert.equal(repair.verified,false);
  assert.deepEqual(repair.pairStatuses.map(({check,target,status,reason})=>({check,target,status,reason})),
    [{...finding,status:'unsupported',reason:'NO_INDEPENDENT_FINDING'}]);
});

test('a confirmed control activation without an eligible mapping does not earn credit',async()=>{
  const finding={check:'control-activation',target:'#button'};
  const repair=await runRepair({raw:{findings:[finding]},agent:{status:'ok',confirmed:[finding]}});
  assert.equal(repair.verified,false);
  assert.deepEqual(repair.attempts,[]);
  assert.equal(repair.pairStatuses[0].reason,'NO_ELIGIBLE_REPAIR_MAPPING');
});

async function workspace(t){
  const parent=process.env.LOCALAPPDATA ? resolve(process.env.LOCALAPPDATA,'hermes','cache','scratch') : process.env.TMPDIR||tmpdir();
  await mkdir(parent,{recursive:true});
  const scratch=await mkdtemp(resolve(parent,'fixproof-dev-eval-test-'));
  t.after(()=>rm(scratch,{recursive:true,force:true,maxRetries:3}));
  return scratch;
}

async function nameOnlyRepair(t,markup,provider){
  const scratch=await workspace(t),fixture='name.html';
  const {outputFiles:[shim]}=await build({stdin:{contents:'export {computeAccessibleName, computeAccessibleDescription, getRole} from "dom-accessibility-api";',resolveDir:process.cwd()},bundle:true,write:false,format:'esm'});
  await Promise.all([
    writeFile(resolve(scratch,fixture),`<!doctype html><html lang="en"><title>Station</title><main><form>${markup}<button>Check</button></form></main></html>`),
    writeFile(resolve(scratch,'dom-accessibility.js'),shim.contents),
    cp('site/repair.js',resolve(scratch,'repair.js')),cp('site/collector.js',resolve(scratch,'collector.js')),
    cp(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')),resolve(scratch,'axe.min.js')),
  ]);
  const server=await serve({dist:scratch,fixtures:scratch,documents:[fixture]});
  t.after(()=>server.close());
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const finding={check:'field-name',target:'#station'};
  return runRepair({browser,base:server.url,fixture,external:true,raw:{findings:[finding]},
    agent:{status:'ok',confirmed:[finding]},provider});
}

test('nearby preceding sibling text can verify a name without claiming form task recovery',async t=>{
  let calls=0;
  const repair=await nameOnlyRepair(t,'<div id="caption"><strong>Station code</strong></div><input id="station" required>',async ({evidence,task})=>{
    calls++;
    const source=evidence.nodes.find(node=>node.purposes.includes('label'));
    assert.equal(source?.selector,'#caption');
    assert.equal(source?.text,'Station code');
    assert.equal(task.error,null);
    return {operations:[{op:'linkLabel',target:task.field,related:source.selector,value:null}]};
  });
  assert.equal(repair.status,'verified',repair.reason);
  assert.deepEqual(repair.verifiedPairs,[{check:'field-name',target:'#station'}]);
  assert.equal(repair.taskRecovered,false);
  assert.equal(calls,1);
});

test('an ungrounded nearby name never reaches the repair provider',async t=>{
  let calls=0;
  const repair=await nameOnlyRepair(t,'<div>Account code</div><div>Station code</div><input id="station" required>',async ()=>{
    calls++;
    return {operations:[]};
  });
  assert.equal(repair.status,'unsupported');
  assert.equal(repair.pairStatuses[0].reason,'FORM_NAME_SOURCE_UNGROUNDED');
  assert.equal(repair.verified,false);
  assert.equal(calls,0);
});

test('multiple repair groups on one page retain their own provider receipts and exact pair proof',async t=>{
  const {runEvaluation}=await import('../scripts/eval.mjs');
  const scratch=await workspace(t),fixtures=resolve(scratch,'fixtures');
  await mkdir(fixtures);
  await writeFile(resolve(fixtures,'grouped.html'),`<!doctype html><html lang="en"><title>Groups</title><main>
    <button id="first" aria-controls="first-panel" onclick="this.nextElementSibling.hidden=false">First panel</button><p id="first-panel" hidden>First content</p>
    <button id="second" aria-controls="second-panel" onclick="this.nextElementSibling.hidden=false">Second panel</button><p id="second-panel" hidden>Second content</p>
    </main></html>`);
  const defects=['#first','#second'].map(target=>({check:'expanded-state',target}));
  const manifest=resolve(scratch,'manifest.json');
  await writeFile(manifest,JSON.stringify({version:2,pages:{groups:{fixture:'grouped.html',defects:[defects[0]]}}}));
  const transport=[];
  const env={LOCALAPPDATA:scratch,FIXPROOF_TRUSTED_SYNTHETIC_EXTERNAL:'1',FIXPROOF_MODEL_API_KEY:'not-real',FIXPROOF_MODEL_ID:'offline-groups',
    FIXPROOF_DAILY_CALL_LIMIT:'3',FIXPROOF_MODEL_BASE_URL:'https://provider.invalid/v1/'};
  const result=await runEvaluation(['--fixtures',fixtures,'--manifest',manifest,'--out',resolve(scratch,'result.jsonl'),
    '--agent','live','--repair','live'],{env,onLine:()=>{},fetcher:async(url,options)=>{
    assert.equal(url,'https://provider.invalid/v1/chat/completions');
    const {messages,response_format}=JSON.parse(options.body);
    const {name}=response_format.json_schema, payload=JSON.parse(messages[1].content);
    transport.push(name);
    let answer;
    if(name==='fixproof_repair'){
      assert.equal(payload.kind,'generic');
      assert.equal(payload.task,null);
      assert.equal(payload.evidence.findings.length,1);
      assert.deepEqual(Object.keys(payload.evidence).sort(),['findings','nodes']);
      const [{target}]=payload.evidence.findings;
      answer={operations:[{op:'setExpanded',target,related:`${target}-panel`,value:null}]};
    } else {
      assert.equal(name,'fixproof_hypotheses');
      answer={steps:[],hypotheses:defects.map(finding=>({...finding,severity:2,
        quote:'"expanded":null',evidenceId:payload.evidence.find(row=>row.target===finding.target&&row.vector).id}))};
    }
    return new Response(JSON.stringify({model:'offline-groups',choices:[{message:{content:JSON.stringify(answer)}}]}));
  }});
  const [run,page,complete]=(await readFile(result.path,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(result.ok,true);
  assert.ok(run.runtimeSha256['dist/generic-repair.js']);
  assert.deepEqual(page.repair.pairStatuses.map(({check,target,status,taskRecovered})=>({check,target,status,taskRecovered})),
    defects.map(finding=>({...finding,status:'verified',taskRecovered:'n/a'})),JSON.stringify(page.repair.attempts.map(({status,reason})=>({status,reason}))));
  assert.equal(page.repair.providerResponses.length,2);
  assert.deepEqual(transport,['fixproof_hypotheses','fixproof_repair','fixproof_repair']);
  assert.equal(page.agentMetrics.verified,2);
  assert.equal(page.agentMetrics.taskRecovered,0);
  assert.equal(complete.repairTotals.verified,2);
  assert.equal(complete.repairRollup.verifiedManifestPairs,1);
  assert.equal(complete.repairTotals.providerResponses,2);
  assert.equal(complete.repairTotals.taskRecovered,0);
});

test('after repeated malformed diagnosis an incomplete form still repairs its grounded rule finding',async t=>{
  const {runEvaluation}=await import('../scripts/eval.mjs');
  const scratch=await workspace(t),fixtures=resolve(scratch,'fixtures');
  await mkdir(fixtures);
  await writeFile(resolve(fixtures,'form.html'),`<!doctype html><html lang="en"><title>Form</title><main>
    <form><span>Reply email</span><input id="mail" type="email" required><button>Check</button></form></main></html>`);
  const finding={check:'field-name',target:'#mail'}, manifest=resolve(scratch,'manifest.json');
  await writeFile(manifest,JSON.stringify({version:2,pages:{form:{fixture:'form.html',defects:[finding]}}}));
  const env={LOCALAPPDATA:scratch,FIXPROOF_TRUSTED_SYNTHETIC_EXTERNAL:'1',FIXPROOF_MODEL_API_KEY:'not-real',FIXPROOF_MODEL_ID:'offline-form',
    FIXPROOF_DAILY_CALL_LIMIT:'9',FIXPROOF_LOCAL_BUDGET_CAP:'3',FIXPROOF_MODEL_BASE_URL:'https://provider.invalid/v1/'};
  const requests=[];
  const result=await runEvaluation(['--fixtures',fixtures,'--manifest',manifest,'--out',resolve(scratch,'result.jsonl'),
    '--agent','live','--repair','live'],{env,onLine:()=>{},fetcher:async(url,options)=>{
    assert.equal(url,'https://provider.invalid/v1/chat/completions');
    const {messages,response_format}=JSON.parse(options.body);
    const payload=JSON.parse(messages[1].content);
    let answer;
    if(response_format.json_schema.name==='fixproof_repair'){
      requests.push('repair');
      assert.equal(payload.kind,'form');
      assert.deepEqual(payload.evidence.findings,[finding]);
      assert.equal(payload.task.valid,null);
      answer={operations:[{op:'linkLabel',target:'#mail',related:payload.evidence.nodes.find(row=>row.purposes.includes('label')).selector,value:null}]};
    } else {
      requests.push('diagnosis');
      answer={steps:'invalid envelope',hypotheses:[{...finding,severity:2,quote:'not in the evidence',evidenceId:payload.evidence.find(row=>row.target==='#mail'&&row.vector).id}]};
    }
    return new Response(JSON.stringify({model:'offline-form',choices:[{message:{content:JSON.stringify(answer)}}]}));
  }});
  const [,page,complete]=(await readFile(result.path,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(result.ok,true);
  assert.deepEqual(requests,['diagnosis','diagnosis','repair']);
  assert.equal(page.agent.diagnosticMode,'rules-fallback');
  assert.deepEqual(page.agent.errors,['MODEL_SCHEMA','MODEL_SCHEMA']);
  assert.equal(page.agent.confirmed[0].provenance.source,'rules');
  assert.equal(page.agentMetrics.accurate,null);
  assert.equal(complete.rulesFallbackPages,1);
  assert.equal(complete.agentTotals.pagesAvailable,0);
  assert.equal(complete.agentTotals.verified,0);
  assert.equal(complete.repairTotals.verified,1);
  assert.equal(page.repair.verified,true,JSON.stringify(page.repair.pairStatuses));
  assert.equal(page.repair.taskRecovered,false);
  assert.equal(page.repair.recoveredTaskCount,0);
  assert.equal(page.repair.attempts[0].gap,'FORM_ERROR_SOURCE_UNGROUNDED');
  assert.equal(complete.repairTotals.taskRecovered,0);
  const capped=await runEvaluation(['--fixtures',fixtures,'--manifest',manifest,'--out',resolve(scratch,'capped.jsonl'),
    '--agent','live','--repair','live'],{env,onLine:()=>{},fetcher:async()=>assert.fail('shared cap must deny dispatch')});
  const [,cappedPage]=(await readFile(capped.path,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(capped.ok,false);
  assert.deepEqual(cappedPage.agent.errors,['MODEL_BUDGET_EXHAUSTED']);
  assert.equal(cappedPage.agent.diagnosticMode,undefined);
});

test('development live evaluator records only confirmed repaired pairs using the shared transport',async t => {
  const {runEvaluation} = await import('../scripts/eval.mjs');
  const scratch=await workspace(t);
  const env = {FIXPROOF_MODEL_API_KEY:'not-a-real-key',FIXPROOF_MODEL_ID:'mock-dev-eval',FIXPROOF_DAILY_CALL_LIMIT:'9',
    FIXPROOF_MODEL_BASE_URL:'https://provider.invalid/v1/',LOCALAPPDATA:scratch};
  const requests = [];
  const output = await runEvaluation(['--agent','live'],{env,fetcher:async (url,options) => {
    assert.equal(url,'https://provider.invalid/v1/chat/completions');
    const request = JSON.parse(options.body);
    const schema = request.response_format.json_schema;
    const payload = JSON.parse(request.messages[1].content);
    requests.push({schema:schema.name,payload});
    let answer;
    if (schema.name === 'fixproof_repair') {
      assert.ok(schema.schema.properties.operations);
      const task=payload.evidence.task??payload.task;
      assert.ok(task);
      assert.ok(!Object.hasOwn(payload,'candidates'));
      const op=(op,target,related=null,value=null)=>({op,target,related,value});
      answer=task.field ? {operations:[op('linkLabel',task.field,payload.evidence.nodes.find(node=>node.purposes.includes('label')).selector),
        op('markInvalidAndDescribe',task.field,task.error),op('focusFirstInvalidOnSubmit',task.form)]} : {operations:[op('dialogize','#not-observed',task.opener,task.title)]};
    } else {
      const form = payload.evidence.find(row => row.target === '#email' && row.vector?.name === '');
      const modal = payload.evidence.find(row => row.target === '#preferences' && row.vector?.name === '');
      answer = {hypotheses:form ? [{check:'field-name',target:'#email',severity:4,evidenceId:form.id,quote:'"name":""'},
        {check:'control-name',target:'#email',severity:1,evidenceId:form.id,quote:'"name":""'}] : modal ?
        [{check:'dialog-name',target:'#preferences',severity:3,evidenceId:modal.id,quote:'"name":""'}] : [],steps:[]};
    }
    return new Response(JSON.stringify({model:'mock-dev-eval',choices:[{message:{content:JSON.stringify(answer)}}]}));
  },outDirectory:scratch,onLine:()=>{}});

  assert.equal(output.ok,false);
  const rows = (await readFile(output.path,'utf8')).trim().split('\n').map(JSON.parse);
  const pages = Object.fromEntries(rows.filter(x=>x.type==='page').map(x=>[x.key,x]));
  assert.equal(rows.at(-1).recorded,Object.keys(pages).length);
  assert.equal(rows.at(-1).status,'partial');
  assert.equal(pages.form.repair.verified,true,JSON.stringify(pages.form.repair));
  assert.equal(pages.form.repair.taskRecovered,true);
  assert.equal(pages.form.repair.providerResponses.length,1);
  assert.equal(pages.form.agentMetrics.verified,1);
  assert.equal(pages.form.agentMetrics.taskRecovered,1);
  assert.equal(pages.form.agent.unconfirmed.find(h=>h.check==='control-name').verified ?? false,false);
  assert.deepEqual(pages.form.agent.confirmed.filter(h=>h.verified).map(h=>[h.check,h.target]),[['field-name','#email']]);
  assert.equal(pages.modal.repair.error,'MODEL_SCHEMA');
  assert.equal(pages.modal.repair.verified,false);
  assert.equal(pages.modal.agentMetrics.verified,0);
  assert.ok(['alerts','controls','control'].every(kind=>pages[kind].repair.status==='not-applicable'&&pages[kind].repair.reason==='NO_CONFIRMED_FINDINGS'));
  assert.deepEqual(requests.filter(r=>r.schema==='fixproof_repair').map(r=>r.payload.kind==='modal'?'dialog':r.payload.kind),['form','dialog']);
  const ledger = resolve(scratch,'hermes','cache','scratch','fixproof-model-budget');
  const [day] = await readdir(ledger);
  assert.equal((await readdir(resolve(ledger,day))).length,requests.length);
});

test('external live-mode evaluation follows renamed DOM evidence without sending manifest data',async t=>{
  const [{runEvaluation},{generateVariation},{digest}]=await Promise.all([
    import('../scripts/eval.mjs'),import('../scripts/generate-variation.mjs'),import('../scripts/score.mjs'),
  ]);
  const scratch=await workspace(t);
  const directory=resolve(scratch,'variation');
  const {fixtures,manifest,sourceSha256}=await generateVariation(directory,'integration-v2');
  await assert.rejects(generateVariation(directory,'another-seed'),{code:'EEXIST'});
  const pages=Object.entries(JSON.parse(await readFile(manifest,'utf8')).pages);
  assert.equal(pages.length,5);
  assert.ok(pages.every(([key,{fixture,defects}])=>key.startsWith('variant-')&&fixture.startsWith('case-')&&defects.every(row=>row.target.startsWith('#v-'))));
  const requests=[];
  const env={LOCALAPPDATA:scratch,FIXPROOF_MODEL_API_KEY:'not-real',FIXPROOF_MODEL_ID:'offline-variation',
    FIXPROOF_DAILY_CALL_LIMIT:'9',FIXPROOF_MODEL_BASE_URL:'https://provider.invalid/v1/'};
  const fetcher=async (url,options)=>{
    assert.equal(url,'https://provider.invalid/v1/chat/completions');
    const {messages,response_format}=JSON.parse(options.body);
    const {name}=response_format.json_schema;
    const payload=JSON.parse(messages[1].content);
    requests.push(name);
    assert.doesNotMatch(messages[1].content,/variant-[0-9a-f]+-|case-[0-9a-f]+-|axeMap|held-out/);
    let answer;
    if(name==='fixproof_repair'){
      const {nodes}=payload.evidence;
      const task=payload.evidence.task??payload.task;
      const op=(op,target,related=null,value=null)=>({op,target,related,value});
      assert.ok(nodes.some(row=>['Reply mailbox','Reader display options'].includes(row.text)));
      answer={operations:task.field ? [op('linkLabel',task.field,nodes.find(row=>row.purposes.includes('label')).selector),
        op('markInvalidAndDescribe',task.field,task.error),op('focusFirstInvalidOnSubmit',task.form)] : [op('dialogize',task.container,task.opener,task.title)]};
    }else{
      assert.equal(name,'fixproof_hypotheses');
      const row=payload.evidence.find(({vector})=>vector?.name===''&&['textbox','dialog'].includes(vector.role));
      answer={steps:[],hypotheses:row ? [{check:row.vector.role==='textbox'?'field-name':'dialog-name',target:row.target,
        severity:2,evidenceId:row.id,quote:'"name":""'}] : []};
    }
    return new Response(JSON.stringify({model:'offline-variation',choices:[{message:{content:JSON.stringify(answer)}}]}));
  };
  const out=resolve(scratch,'result.jsonl');
  const result=await runEvaluation(['--fixtures',fixtures,'--manifest',manifest,'--out',out,'--agent','live','--repair','live'],{env:{...env,FIXPROOF_TRUSTED_SYNTHETIC_EXTERNAL:'1'},fetcher,onLine:()=>{}});
  const rows=(await readFile(result.path,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(result.ok,true,JSON.stringify(rows.filter(row=>row.repair).map(row=>[row.key,row.repair.status,row.repair.error])));
  assert.deepEqual(rows.filter(row=>row.type==='page').map(row=>row.key),pages.map(([key])=>key));
  const repairs=rows.filter(row=>row.repair?.eligible).map(row=>row.repair);
  assert.equal(repairs.length,2);
  assert.ok(repairs.every(repair=>repair.status==='verified'&&repair.providerResponses[0].model==='offline-variation'),JSON.stringify(repairs));
  assert.equal(repairs[0].repaired.probe.submission,'trusted-keyboard');
  assert.equal(repairs[0].repaired.probe.errorVisibleAfterCorrection,false);
  assert.equal(repairs[1].repaired.probe.closeReturn,repairs[1].baseline.observation.task.opener);
  assert.equal(requests.filter(name=>name==='fixproof_repair').length,2);
  assert.equal(rows.at(-1).sourceIntegrity,'verified');
  assert.equal(rows.at(-1).repairRollup.verifiedManifestPairs,2);
  assert.equal(Object.keys(rows.at(-1).externalSha256).length,pages.length+1);
  for(const [file,hash] of Object.entries(rows.at(-1).externalSha256)) assert.equal(digest(await readFile(resolve(fixtures,file))),hash);
  for(const [file,hash] of Object.entries(sourceSha256)) assert.equal(digest(await readFile(file)),hash);
});

test('external lease refuses integrity verification after a fixture edit',async t=>{
  const {serve}=await import('../scripts/local.mjs');
  const scratch=await workspace(t);
  const file=resolve(scratch,'entry.html');
  await writeFile(file,'<!doctype html><title>Initial</title>');
  const server=await serve({fixtures:scratch,documents:['entry.html']});
  t.after(()=>server.close());
  await server.verifySources();
  const hash=server.externalSha256.get('entry.html');
  await writeFile(file,'<!doctype html><title>Changed</title>');
  await assert.rejects(server.verifySources(),/ASSET_CHANGED_DURING_RUN/);
  assert.equal(server.externalSha256.get('entry.html'),hash);
});
