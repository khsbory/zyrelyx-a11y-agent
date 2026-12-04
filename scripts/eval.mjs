import { spawnSync } from 'node:child_process';
import { mkdir, open, readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { runFixture } from './scenarios.mjs';
import { serve } from './local.mjs';

const git = (...args) => {
  const result=spawnSync('git',args,{encoding:'utf8'});
  if(result.status!==0) throw new Error(`GIT_${args[0]}_FAILED`);
  return result.stdout.trim();
};
const manifestRaw=await readFile('manifest.json','utf8');
const preregistration=git('log','--format=%H','--diff-filter=A','--','manifest.json');
if(!/^[a-f0-9]{40}$/.test(preregistration) || git('show',`${preregistration}:manifest.json`).replaceAll('\r\n','\n').trim()!==manifestRaw.replaceAll('\r\n','\n').trim()) throw new Error('PREREGISTRATION_MISMATCH');
const {pages}=JSON.parse(manifestRaw);
const checked=spawnSync(process.execPath,['scripts/build.mjs'],{stdio:'inherit'});
if(checked.status!==0) throw new Error('BUILD_FAILED');
const digest=data=>createHash('sha256').update(data).digest('hex');
const runtimeFiles=['scripts/eval.mjs','scripts/local.mjs','scripts/scenarios.mjs','package-lock.json','dist/index.html','dist/site.js','dist/collector.js','dist/axe.min.js','dist/dom-accessibility.js','dist/fixtures/fixture.js',...Object.values(pages).map(p=>`dist/fixtures/${p.fixture}`)];
const runtimeSha256=Object.fromEntries(await Promise.all(runtimeFiles.map(async f=>[f,digest(await readFile(f))])));
await mkdir('evidence',{recursive:true});
const path=`evidence/eval-${randomUUID()}.jsonl`;
const log=await open(path,'wx');
const write=async row=>{await log.writeFile(JSON.stringify(row)+'\n'); await log.sync();};
let server,browser;
try {
  server=await serve();
  browser=await chromium.launch();
  await write({type:'run',date:new Date().toISOString(),sourceCommit:git('rev-parse','HEAD'),preregistration,manifestSha256:digest(manifestRaw),runtimeSha256,chromium:browser.version(),mode:'LOCAL_COLLECTION_ONLY'});
  const page=await browser.newPage();
  await page.route('**/*',route=>new URL(route.request().url()).origin===new URL(server.url).origin ? route.continue() : route.abort());
  const baselineMap=[['label','#email','field-name'],['aria-dialog-name','#preferences','dialog-name']];
  let recorded=0;
  for(const [key,spec] of Object.entries(pages)) {
    try {
      const raw=await runFixture(page,server.url,key);
      const expected=new Set(Object.keys(spec.defects));
      const hit=(ids)=>({detected:ids.filter(id=>expected.has(id)).length,verified:null,falsePositives:ids.filter(id=>!expected.has(id)).length,failures:[...expected].filter(id=>!ids.includes(id))});
      const baseline=baselineMap.filter(([rule,selector])=>raw.axe.some(s=>s.violations.some(v=>v.id===rule && v.nodes.some(n=>n.target.length===1 && n.target[0]===selector)))).map(x=>x[2]);
      const collector=hit([...new Set(raw.findings.map(f=>f.check))]);
      const axe=hit(baseline);
      await write({type:'page',key,collector,baseline:axe,raw});
      recorded++;
      console.log(`${key} ${JSON.stringify({collector,axe})}`);
    } catch(error) {
      await write({type:'page-error',key,error:String(error)});
      console.error(`${key} collection failed: ${error.message}`);
      process.exitCode=1;
    }
  }
  await write({type:'complete',status:recorded===Object.keys(pages).length?'ok':'partial',recorded,expected:Object.keys(pages).length});
} finally {
  await Promise.allSettled([log.close(),(async()=>{try {await browser?.close();} finally {await server?.close();}})()]);
  console.log(`JSONL ${path}`);
}
