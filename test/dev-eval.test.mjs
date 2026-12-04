import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

async function workspace(t){
  const parent=process.env.LOCALAPPDATA ? resolve(process.env.LOCALAPPDATA,'hermes','cache','scratch') : process.env.TMPDIR||tmpdir();
  await mkdir(parent,{recursive:true});
  const scratch=await mkdtemp(resolve(parent,'fixproof-dev-eval-test-'));
  t.after(()=>rm(scratch,{recursive:true,force:true,maxRetries:3}));
  return scratch;
}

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
  assert.ok(['alerts','controls','control'].every(kind=>pages[kind].repair.status==='unsupported'));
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
  const result=await runEvaluation(['--fixtures',fixtures,'--manifest',manifest,'--out',out,'--agent','live','--repair','live'],{env,fetcher,onLine:()=>{}});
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
