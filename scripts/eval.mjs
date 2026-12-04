import { cp, mkdir, mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { runFixture } from './scenarios.mjs';
import { localPath, serve } from './local.mjs';
import { developmentFile, digest, git, loadScorer } from './score.mjs';
import { mockProvider, runAgent } from '../agent/core.mjs';
import { localProvider } from '../agent/local-provider.mjs';
import { mockRepairProvider, repairFixtures, runRepair } from './repair.mjs';
import { localRepairProvider } from './repair-provider.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(import.meta.url);
const allowedFlags=new Set(['--fixtures','--manifest','--out','--agent','--repair']);
function parseArgs(argv) {
  const args=new Map();
  for (let i=0;i<argv.length;i+=2) {
    const [flag,value]=argv.slice(i,i+2);
    if (!allowedFlags.has(flag) || args.has(flag) || !value || value.startsWith('--')) throw new Error('USAGE: npm run eval -- [--agent mock|live] [--repair mock|live OR --fixtures DIR --manifest FILE --out OUTSIDE_WORKTREE.jsonl]');
    args.set(flag,value);
  }
  if (args.has('--fixtures')!==args.has('--manifest')) throw new Error('FIXTURES_AND_MANIFEST_REQUIRED_TOGETHER');
  if (args.has('--fixtures') && !args.has('--out')) throw new Error('EXTERNAL_OUT_REQUIRED');
  if (!args.has('--fixtures') && args.has('--out')) throw new Error('OUT_ONLY_FOR_EXTERNAL');
  if(args.has('--agent') && !['mock','live'].includes(args.get('--agent')))throw new Error('AGENT_MODE_INVALID');
  if(args.has('--repair') && !['mock','live'].includes(args.get('--repair')))throw new Error('REPAIR_MODE_INVALID');
  if(args.has('--repair') && args.has('--fixtures'))throw new Error('REPAIR_DEVELOPMENT_ONLY');

  return args;
}

async function main() {
  const args=parseArgs(process.argv.slice(2));
  const development=!args.has('--fixtures');
  const dataset=development?'development':'external';
  const mode=args.get('--agent')??null;
  const repairMode=args.get('--repair')??(development&&mode==='live'?'live':null);
  const cacheRoot=process.env.LOCALAPPDATA ? resolve(process.env.LOCALAPPDATA,'hermes','cache','scratch') : resolve(root,'evidence');
  const provider=mode==='mock'?mockProvider:mode==='live'?localProvider(cacheRoot):null;
  const repairResponses=[];
  const repairProvider=repairMode==='mock'?mockRepairProvider:repairMode==='live'?localRepairProvider(cacheRoot,process.env,row=>repairResponses.push(row)):null;
  const rubric=mode?await readFile(resolve(root,'RUBRIC.md'),'utf8'):null;
  let manifestPath,fixtures,out;
  if (development) {
    manifestPath=resolve(root,developmentFile);
  } else {
    const requested=args.get('--out');
    const filename=basename(requested);
    if (/^[\\/]{2}/.test(requested) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.jsonl$/.test(filename)) throw new Error('LOCAL_JSONL_OUT_REQUIRED');
    const parent=await localPath(dirname(requested));
    out=resolve(parent,filename);
    const distance=relative(root,out);
    if (!isAbsolute(distance) && distance!=='..' && !distance.startsWith(`..${sep}`)) throw new Error('EXTERNAL_OUTSIDE_WORKTREE_REQUIRED');
    fixtures=await localPath(args.get('--fixtures'));
    manifestPath=await localPath(args.get('--manifest'));
    const info=await stat(manifestPath);
    if (!(await stat(fixtures)).isDirectory() || !info.isFile() || info.size>1024*1024 || !manifestPath.endsWith('.json')) throw new Error('LOCAL_FIXTURES_AND_JSON_MANIFEST_REQUIRED');
  }
  const scorer=await loadScorer({cwd:root,manifestPath,development});
  const sourceCommit=git(root,'rev-parse','HEAD').trim();
  let server,repairServer,browser,page,log,path,stage,recorded=0;
  const totals={collector:{expected:0,detected:0,falsePositives:0},baseline:{expected:0,detected:0,falsePositives:0}};
  const agentTotals={pagesAvailable:0,accurate:0,falsePositives:0,classificationMismatch:0,verified:0,taskRecovered:0};
  const repairTotals={expected:repairFixtures.length,recorded:0,verified:0,taskRecovered:0,providerResponses:0};
  let repairUnavailable=false;
  const write=async row=>{await log.writeFile(JSON.stringify(row)+'\n');await log.sync();};
  try {
    // Validate external roots/docs before building or opening a browser.
    const scratch=process.env.LOCALAPPDATA ? resolve(process.env.LOCALAPPDATA,'hermes','cache','scratch') : (process.env.TMPDIR || resolve('evidence'));
    await mkdir(scratch,{recursive:true});
    stage=await mkdtemp(resolve(scratch,'fixproof-runtime-'));
    server=await serve({fixtures,documents:scorer.plan.map(({fixture})=>fixture),dist:resolve(stage,'dist')});
    // Stage an immutable per-run copy of the public collector/dependencies. The
    // normal UI build can rebuild shared dist independently while this runs.
    await mkdir(resolve(stage,'dist'),{recursive:true});
    await cp(resolve(root,'site/collector.js'),resolve(stage,'dist/collector.js'));
    if (development) await cp(resolve(root,'fixtures'),resolve(stage,'dist/fixtures'),{recursive:true});
    if(repairMode)repairServer=await serve({fixtures:resolve(stage,'dist/fixtures/repair'),documents:repairFixtures});
    await cp(require.resolve('axe-core/axe.min.js'),resolve(stage,'dist/axe.min.js'));
    await build({stdin:{contents:'export {computeAccessibleName,computeAccessibleDescription,getRole} from "dom-accessibility-api";',resolveDir:root},
      bundle:true,format:'esm',outfile:resolve(stage,'dist/dom-accessibility.js')});
    const files=['scripts/eval.mjs','scripts/local.mjs','scripts/scenarios.mjs','scripts/score.mjs','package-lock.json','dist/collector.js','dist/axe.min.js','dist/dom-accessibility.js'];
    if(mode)files.push('agent/core.mjs','agent/local-provider.mjs','RUBRIC.md');
    if(repairMode)files.push('scripts/repair.mjs','scripts/repair-provider.mjs','agent/core.mjs',...repairFixtures.map(fixture=>`dist/fixtures/repair/${fixture}`));
    if (development) files.push('dist/fixtures/fixture.js',...scorer.plan.map(({fixture})=>`dist/fixtures/${fixture}`));
    const runtimeSha256=Object.fromEntries(await Promise.all([...new Set(files)].map(async path=>[path,digest(await readFile(resolve(path.startsWith('dist/')?stage:root,path)))])));
    browser=await chromium.launch({
      args:['--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
      proxy:{server:server.url,bypass:['<-loopback>',new URL(server.url).host,...(repairServer?[new URL(repairServer.url).host]:[])].join(',')},
    });
    page=await browser.newPage({serviceWorkers:'block',acceptDownloads:false});
    if(development) await mkdir('evidence',{recursive:true});
    path=out ?? `evidence/eval-${dataset}-${randomUUID()}.jsonl`;
    log=await open(path,'wx');
    await write({type:'run',version:2,dataset,date:new Date().toISOString(),sourceCommit,preregistration:scorer.preregistration,manifestSha256:scorer.manifestSha256,runtimeSha256,chromium:browser.version(),mode:mode?`AGENT_${mode.toUpperCase()}`:'LOCAL_COLLECTION_ONLY',mockBenchmarkEligible:mode==='mock'?false:null,...(repairMode?{repairMode,repairBenchmarkEligible:false}:{})});
    for (const {key,fixture} of scorer.plan) {
      let raw,score,agent,agentMetrics,recheck;
      try {
        raw=await runFixture(page,server.url,key,{fixture,external:!development});
        score=scorer.score(key,raw);
        if(mode){
          agent=await runAgent({raw,rubric,provider,reprobe:async({steps})=>{
            const fresh=await runFixture(page,server.url,key,{fixture,external:!development,requested:steps});
            recheck={findings:fresh.findings,requested:steps,performed:fresh.observations.filter(x=>x.planned),coverage:fresh.coverage};
            return fresh.findings;
          }});
          agentMetrics=scorer.agentScore(key,agent);
          if(agentMetrics.status==='ok'){
            agentTotals.pagesAvailable++;
            for(const metric of ['accurate','falsePositives','classificationMismatch','verified','taskRecovered'])agentTotals[metric]+=agentMetrics[metric];
          } else if(mode==='live')process.exitCode=1;
        }
      } catch(error) {
        await write({type:'page-error',key,fixture,error:String(error)});
        console.error(`${key} collection/scoring failed`);
        process.exitCode=1;
        continue;
      }
      await write({type:'page',key,fixture,...score,raw,...(mode?{agent,agentMetrics,recheck}: {})});
      for (const [arm,values] of Object.entries(totals)) for (const metric of Object.keys(values)) values[metric]+=score[arm][metric];
      recorded++;
      console.log(`${key} collector=${score.collector.detected}/${score.collector.expected} axe=${score.baseline.detected}/${score.baseline.expected}${mode?` agent-${mode}=${agentMetrics.accurate??'unavailable'} fp=${agentMetrics.falsePositives??'unavailable'} verified=${agentMetrics.verified??'unavailable'} taskRecovered=${agentMetrics.taskRecovered??'unavailable'} denied=${agent.rejectedSteps} errors=${agent.errors.join(',')||'-'}${mode==='mock'?' (smoke only)':''}`:''}`);
    }
    if(repairMode)for(const fixture of repairFixtures){
      const start=repairResponses.length;
      let result;
      try {
        result=await runRepair({browser,base:repairServer.url,fixture,provider:async request=>{
          const output=await repairProvider(request);
          if(repairMode==='live'&&repairResponses.length!==start+1)throw new Error('MODEL_RESPONSE_UNACCOUNTED');
          return output;
        }});
      } catch {
        result={fixture,status:'unavailable',error:'REPAIR_BROWSER_ERROR',verified:false,taskRecovered:false};
      }
      const providerResponses=repairResponses.slice(start);
      await write({type:'repair',mode:repairMode,benchmarkEligible:false,...result,providerResponses});
      repairTotals.recorded++;
      repairTotals.verified+=Number(result.verified);
      repairTotals.taskRecovered+=Number(result.taskRecovered);
      repairTotals.providerResponses+=providerResponses.length;
      if(result.status==='unavailable'||result.error?.startsWith('MODEL_')){
        repairUnavailable=true;
        process.exitCode=1;
      }
      console.log(`${fixture} repair-${repairMode}=${result.taskRecovered?'recovered':result.status} verified=${result.verified} taskRecovered=${result.taskRecovered} error=${result.error??'-'} (unscored)`);
    }
    await write({type:'complete',dataset,status:recorded===scorer.plan.length&&(!mode||agentTotals.pagesAvailable===scorer.plan.length)&&!repairUnavailable?'ok':'partial',recorded,expected:scorer.plan.length,totals,...(mode?{agentMode:mode,agentTotals}:{}),...(repairMode?{repairMode,repairTotals}:{}),externalSha256:Object.fromEntries(server.externalSha256)});
  } finally {
    try { await browser?.close(); }
    finally {
      try { await Promise.all([server?.close(),repairServer?.close()]); }
      finally {
        try { await log?.close(); }
        finally { if (stage) await rm(stage,{recursive:true,force:true,maxRetries:3}); }
      }
    }
    if (path) console.log(`JSONL ${path}`);
  }
}

await main().catch(error=>{console.error(error.message);process.exitCode=1;});
