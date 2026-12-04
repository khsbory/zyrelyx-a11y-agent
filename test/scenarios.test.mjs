import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runFixture } from '../scripts/scenarios.mjs';
import { chromium } from 'playwright';
import { serve } from '../scripts/local.mjs';

test('browser loads a fresh fixture and calls prepare before each probe', async () => {
  const server=await serve();
  try {
    const browser=await chromium.launch();
    try {
      const page=await browser.newPage();
      const shell=await page.goto(server.url);
      assert.equal(shell.status(),200);
      await page.frameLocator('#fixture').locator('#email').waitFor({timeout:3000});
      let preparations=0;
      const result=await runFixture(page,server.url,'modal',{prepare:async frame=>{
        assert.equal(await frame.locator('[role=dialog]').isVisible(),false,'fresh unloaded interaction state');
        await frame.locator('[role=dialog]').evaluate(dialog=>dialog.setAttribute('aria-label','Patched heading'));
        preparations++;
      }});
      assert.ok(preparations >= 3,'initial, pointer and keyboard documents must be prepared');
      assert.ok(!result.findings.some(row=>row.check==='dialog-name'));
    } finally {await browser.close();}
  } finally {await server.close();}
});

const cli=fileURLToPath(new URL('../scripts/eval.mjs',import.meta.url));
const exec=promisify(execFile);

test('external CLI scores exact targets on independent nested fixtures and never sends a form or off-origin request', {timeout:120000}, async () => {
  const scratchRoot=process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA,'hermes','cache','scratch') : process.env.TMPDIR || tmpdir();
  await mkdir(scratchRoot,{recursive:true});
  const scratch=await mkdtemp(join(scratchRoot,'fixproof-external-'));
  const fixtures=join(scratch,'fixtures');
  const nested=join(fixtures,'nested');
  await mkdir(nested,{recursive:true});
  const requests=[];
  const sentinel=createServer((req,res)=>{requests.push(req.url);res.writeHead(204).end();});
  await new Promise(resolve=>sentinel.listen(0,'127.0.0.1',resolve));
  try {
    const sink=`http://127.0.0.1:${sentinel.address().port}/sink`;
    await writeFile(join(nested,'novel.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><title>Ledger</title><link rel="stylesheet" href="look.css"><script src="smoke.js" defer></script><main><h1>Ledger</h1>
      <input id="one"><input id="two"><button id="roll" type="button">Reconcile</button><p id="x" data-status></p><p id="y" data-status></p>
      <button id="launch" type="button">Quarter details</button><section id="quarter" role="dialog" aria-modal="true" aria-label="Quarter details" hidden><button id="small" type="button">Amounts</button><button id="done" type="button" data-dialog-close>Finish</button></section>
      <button id="show" type="button">Reveal section</button><section id="panel" role="dialog" hidden><p>Details</p></section>
      <form action="${sink}"><input type="hidden" name="synthetic" value="not-a-secret"><button type="submit">Proceed</button></form><img src="${sink}" alt="Placeholder"></main></html>`);
    await writeFile(join(nested,'look.css'),'body { color: #000; background: #fff; }');
    await writeFile(join(nested,'smoke.js'),`fetch('${sink}').catch(()=>{});
      const get=id=>document.getElementById(id);
      get('roll').onclick=()=>{get('x').textContent='Posted';get('y').textContent='Balanced';};
      get('launch').onclick=()=>{get('quarter').hidden=false;get('small').focus();};
      get('show').onclick=()=>{get('panel').hidden=false;};
      get('done').onclick=()=>{get('quarter').hidden=true;};`);
    await writeFile(join(nested,'other.html'),`<!doctype html><html lang="en"><title>Receipts</title><main><h1>Receipts</h1><label>Reference <input></label><button id="open">Receipts</button><dialog id="native" aria-label="Receipts"><button type="button" autofocus>Export</button><button type="button" data-dialog-close>Back</button></dialog><button id="outside">Continue</button></main><script>
      document.querySelector('#open').onclick=()=>document.querySelector('#native').showModal();
      document.querySelector('[data-dialog-close]').onclick=()=>document.querySelector('#native').close();</script></html>`);
    const manifest=join(scratch,'answers.json');
    const novel={fixture:'nested/novel.html',defects:[
      {check:'field-name',target:'#one'},{check:'field-name',target:'#two'},
      {check:'status-live',target:'#x'},{check:'status-live',target:'#y'},
      {check:'dialog-trap',target:'#quarter'},{check:'dialog-return',target:'#quarter'},{check:'dialog-name',target:'#panel'},
      {check:'status-update',target:'#y'},
    ],axeMap:[{rule:'label',target:'#one',check:'field-name'},{rule:'aria-dialog-name',target:'#panel',check:'dialog-name'}]};
    await writeFile(manifest,JSON.stringify({version:2,pages:{independent:novel,another:{fixture:'nested/other.html',defects:[]}}}));
    await assert.rejects(exec(process.execPath,[cli,'--fixtures',fixtures,'--manifest',manifest],{cwd:scratch}),/EXTERNAL_OUT_REQUIRED/);
    await assert.rejects(exec(process.execPath,[cli,'--fixtures',fixtures,'--manifest',manifest,'--out',fileURLToPath(new URL('../blocked.jsonl',import.meta.url))],{cwd:scratch}),/EXTERNAL_OUTSIDE_WORKTREE_REQUIRED/);
    const out=join(scratch,'result.jsonl');
    const flags=['--fixtures',fixtures,'--manifest',manifest,'--out',out];
    const result=await exec(process.execPath,[cli,...flags],{cwd:scratch,timeout:105000});
    assert.ok(result.stdout.includes('result.jsonl'));
    const evidence=scratch;
    const files=(await readdir(evidence)).filter(name=>name==='result.jsonl');
    assert.equal(files.length,1);
    const [run,page,control,complete]=(await readFile(join(evidence,files[0]),'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(run.dataset,'external');
    assert.equal(run.preregistration,null);
    assert.equal(run.manifestSha256,createHash('sha256').update(await readFile(manifest)).digest('hex'));
    assert.equal(page.key,'independent');
    assert.equal(page.collector.detected,7);
    assert.equal(page.collector.falsePositives,0);
    assert.deepEqual(page.collector.failures,[{check:'status-update',target:'#y'}]);
    assert.deepEqual(page.baseline.hits,[{check:'field-name',target:'#one'},{check:'dialog-name',target:'#panel'}]);
    assert.ok(page.baseline.unmapped.some(row=>row.rule==='label' && row.target[0]==='#two'));
    assert.equal(control.collector.falsePositives,0);
    assert.ok(control.raw.observations.some(row=>row.dialogObservations?.some(step=>step.action==='Escape' && step.focused==='#open' && !step.visible)));
    assert.ok(page.raw.observations.some(row=>row.dialogObservations?.some(step=>step.action==='Tab' && !step.inside)));
    assert.deepEqual([complete.status,complete.recorded,complete.expected],['ok',2,2]);
    assert.deepEqual(Object.keys(complete.externalSha256).sort(),['nested/look.css','nested/novel.html','nested/other.html','nested/smoke.js']);
    assert.deepEqual(requests,[]);

    await assert.rejects(exec(process.execPath,[cli,'--manifest',manifest],{cwd:scratch}),/FIXTURES_AND_MANIFEST_REQUIRED_TOGETHER/);
    const unsafeManifest=join(scratch,'unsafe.json');
    const unsafeFlags=['--fixtures',fixtures,'--manifest',unsafeManifest,'--out',join(scratch,'unsafe-result.jsonl')];
    for (const fixture of ['../outside.html','https://example.invalid/page.html','nested/%2e%2e/x.html','nested/file.html?key=1']) {
      await writeFile(unsafeManifest,JSON.stringify({version:2,pages:{unsafe:{fixture,defects:[]}}}));
      await assert.rejects(exec(process.execPath,[cli,...unsafeFlags],{cwd:scratch}),/INVALID_MANIFEST_PAGE/);
    }
    const outside=join(scratch,'outside');
    await mkdir(outside);
    await writeFile(join(outside,'leak.html'),'<p>Synthetic negative</p>');
    await symlink(outside,join(fixtures,'escaped'),process.platform==='win32'?'junction':'dir');
    await writeFile(unsafeManifest,JSON.stringify({version:2,pages:{unsafe:{fixture:'escaped/leak.html',defects:[]}}}));
    await assert.rejects(exec(process.execPath,[cli,...unsafeFlags],{cwd:scratch}),/ASSET_SYMLINK_DENIED/);
    assert.deepEqual((await readdir(evidence)).filter(name=>name.endsWith('.jsonl')),files);
  } finally { await new Promise((resolve,reject)=>sentinel.close(err=>err?reject(err):resolve())); }
});
