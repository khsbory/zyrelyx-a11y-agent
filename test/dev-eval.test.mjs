import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

test('development live evaluator records only confirmed repaired pairs using the shared transport',async t => {
  const {runEvaluation} = await import('../scripts/eval.mjs');
  const scratch = await mkdtemp(resolve(process.env.TMPDIR || tmpdir(),'fixproof-dev-eval-test-'));
  t.after(() => rm(scratch,{recursive:true,force:true,maxRetries:3}));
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
      assert.deepEqual(schema.schema.properties.recipe.enum,payload.candidates);
      assert.equal(payload.evidence.supported,true);
      // A corrupt response must not yield an edit or verified pair.
      answer = {recipe:'form-name-validation'};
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
  assert.deepEqual(requests.filter(r=>r.schema==='fixproof_repair').map(r=>r.payload.kind),['form','modal']);
  const ledger = resolve(scratch,'hermes','cache','scratch','fixproof-model-budget');
  const [day] = await readdir(ledger);
  assert.equal((await readdir(resolve(ledger,day))).length,requests.length);
});
