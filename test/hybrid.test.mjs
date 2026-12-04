import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const cli=fileURLToPath(new URL('../scripts/eval.mjs',import.meta.url));
const exec=promisify(execFile);
const expected={check:'status-live',target:'#tide-reading'};

test('external browser CLI credits a nominated exact pair only after executing the returned Space probe', {timeout:90000}, async()=>{
  const scratchRoot=process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA,'hermes','cache','scratch') : process.env.TMPDIR||tmpdir();
  await mkdir(scratchRoot,{recursive:true});
  const scratch=await mkdtemp(join(scratchRoot,'fixproof-hybrid-'));
  try {
    const fixtures=join(scratch,'fixtures');
    await mkdir(fixtures);
    await writeFile(join(fixtures,'tide.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><title>Tide desk</title><main><h1>Tide desk</h1>
      <button id="measure">Check depth</button><p id="tide-reading" data-status>Awaiting reading</p><p id="wind-reading" data-status>Awaiting reading</p>
      <p id="harbor-reading" data-status>Awaiting reading</p></main>
      <script>document.querySelector('#measure').addEventListener('keydown',event=>{
        if(event.code==='Space' && event.isTrusted && !sessionStorage.getItem('measured')){
          sessionStorage.setItem('measured','1');
          document.querySelector('#tide-reading').textContent='Depth: 3 metres';
          document.querySelector('#harbor-reading').textContent='Harbor: calm';
        }
      });</script>`);
    const manifest=join(scratch,'answers.json');
    await writeFile(manifest,JSON.stringify({version:2,pages:{neutral:{fixture:'tide.html',defects:[expected]}}}));
    const preload=join(scratch,'provider-double.mjs');
    const receipt=join(scratch,'transport.json');
    await writeFile(preload,`import assert from 'node:assert/strict';
      import {writeFile} from 'node:fs/promises';
      globalThis.fetch=async(url,options)=>{
        assert.equal(url,'https://example.invalid/v1/chat/completions');
        assert.equal(options.headers.Authorization,'Bearer synthetic');
        const request=JSON.parse(options.body);
        assert.equal(request.response_format.json_schema.name,'fixproof_hypotheses');
        const {evidence,allowedSteps}=JSON.parse(request.messages[1].content);
        const targets=['#tide-reading','#wind-reading'];
        const hypotheses=targets.map(target=>({check:'status-live',target,severity:3,evidenceId:evidence.find(row=>row.target===target).id,quote:'"target":"'+target+'"'}));
        const step={target:'#measure',action:'Space',valueMode:'none'};
        const steps=[step,{...step,target:'#wind-reading'}];
        await writeFile(${JSON.stringify(receipt)},JSON.stringify({allowedSteps,steps}),{flag:'wx'});
        return {ok:true,status:200,json:async()=>({choices:[{message:{content:JSON.stringify({hypotheses,steps})}}]})};
      };`);
    const out=join(scratch,'result.jsonl');
    await assert.rejects(exec(process.execPath,[cli,'--fixtures',fixtures,'--manifest',manifest,'--out',out,'--agent','live'],{
      cwd:scratch,timeout:10000,env:{...process.env,FIXPROOF_TRUSTED_SYNTHETIC_EXTERNAL:''},
    }),/EXTERNAL_LIVE_REQUIRES_TRUSTED_SYNTHETIC_FIXTURES/);
    await exec(process.execPath,['--import',pathToFileURL(preload).href,cli,'--fixtures',fixtures,'--manifest',manifest,'--out',out,'--agent','live'],{
      cwd:scratch,timeout:80000,env:{...process.env,
        PLAYWRIGHT_BROWSERS_PATH:dirname(dirname(dirname(chromium.executablePath()))),NODE_OPTIONS:'',LOCALAPPDATA:scratch,
        FIXPROOF_TRUSTED_SYNTHETIC_EXTERNAL:'1',FIXPROOF_MODEL_API_KEY:'synthetic',FIXPROOF_MODEL_ID:'double',FIXPROOF_DAILY_CALL_LIMIT:'2',FIXPROOF_MODEL_BASE_URL:'https://example.invalid/v1/'},
    });
    const [run,page,complete]=(await readFile(out,'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(page.type,'page');
    assert.ok(page.raw.observations.some(row=>row.target==='#measure' && row.action==='Enter'),'fixture reached with real browser');
    assert.equal(page.collector.detected,0);
    assert.equal(page.baseline.detected,0);
    assert.equal(page.agent.confirmed.length,1,'Space-only finding was independently observed');
    const {allowedSteps,steps}=JSON.parse(await readFile(receipt,'utf8'));
    assert.ok(allowedSteps.some(step=>JSON.stringify(step)===JSON.stringify(steps[0])));
    assert.equal(page.agent.rejectedSteps,1);
    assert.deepEqual(page.agent.stepRejections,[{attempt:1,index:1,code:'STEP_NOT_ALLOWED'}]);
    assert.deepEqual(page.agent.hypothesisRejections,[]);
    assert.deepEqual(page.agent.steps,steps.slice(0,1));
    const [performed]=page.recheck.performed;
    assert.deepEqual(performed.requestedStep,steps[0]);
    assert.equal(performed.action,'Space');
    assert.ok(performed.repeat.findings.some(f=>f.target===expected.target&&f.check===expected.check));
    assert.ok(performed.findings.some(f=>f.target==='#harbor-reading'),'unnominated changes remain in raw provenance');
    assert.deepEqual(page.agent.confirmed[0].provenance,{source:'agent-probe',stepIndex:0,repetitions:2});
    assert.equal(page.agent.confirmed[0].observed.after,'Depth: 3 metres');
    assert.deepEqual(page.agent.unconfirmed.map(h=>h.target),['#wind-reading']);
    assert.deepEqual(page.hybrid.hits,[expected]);
    assert.equal(page.hybrid.falsePositives,0);
    assert.deepEqual(page.probeTotals,{returned:2,accepted:1,rejected:1,executed:1,corroborated:1,skipped:0,errors:0});
    assert.deepEqual(complete.probeTotals,page.probeTotals);
    assert.equal(complete.totals.hybrid.detected,1);
    assert.equal(complete.agentTotals.accurate,1);
    assert.equal(run.mode,'AGENT_LIVE'); // The CLI transport path, not a claim of a live model dispatch.
    const budget=join(scratch,'hermes','cache','scratch','fixproof-model-budget');
    const [day]=await readdir(budget);
    assert.deepEqual(await readdir(join(budget,day)),['1.slot']);
  } finally {await rm(scratch,{recursive:true,force:true,maxRetries:3});}
});

test('repair rollup reconciles partial pages, unavailable pages, and exact pair totals independently',async()=>{
  const {summarizeRepairs}=await import('../scripts/eval.mjs');
  const result=summarizeRepairs([
    {status:'partially-verified',pairStatuses:[{status:'verified'},{status:'abstained'}]},
    {status:'unavailable',pairStatuses:[{status:'verified'},{status:'unavailable'}]},
    {status:'not-applicable',pairStatuses:[]},
  ],4);
  assert.deepEqual(result,{
    status:'partial',
    pages:{expected:4,recorded:3,missing:1,unavailable:1,partiallyVerified:1,statuses:{'partially-verified':1,unavailable:1,'not-applicable':1}},
    pairs:{confirmed:4,verified:2,unavailable:1,notVerified:2,statuses:{verified:2,abstained:1,unavailable:1}},
  });
});