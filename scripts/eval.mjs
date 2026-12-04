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
import { mockProvider, openAIProvider, runAgent } from '../agent/core.mjs';
import { makeRepairProvider } from '../agent/repair-transport.mjs';
import { creditDevelopmentRepair, localReserve, mockDevelopmentRepairProvider, runDevelopmentRepair } from './dev-eval.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(import.meta.url);
const allowedFlags=new Set(['--fixtures','--manifest','--out','--agent','--repair']);
const repairAssets=['dev-repair.js','generic-repair.js'];
function parseArgs(argv) {
  const args=new Map();
  for (let i=0;i<argv.length;i+=2) {
    const [flag,value]=argv.slice(i,i+2);
    if (!allowedFlags.has(flag) || args.has(flag) || !value || value.startsWith('--')) throw new Error('USAGE: npm run eval -- [--agent mock|live] [--repair mock|live] [--fixtures DIR --manifest FILE --out OUTSIDE_WORKTREE.jsonl]');
    args.set(flag,value);
  }
  if (args.has('--fixtures')!==args.has('--manifest')) throw new Error('FIXTURES_AND_MANIFEST_REQUIRED_TOGETHER');
  if (args.has('--fixtures') && !args.has('--out')) throw new Error('EXTERNAL_OUT_REQUIRED');
  if (!args.has('--fixtures') && args.has('--out')) throw new Error('OUT_ONLY_FOR_EXTERNAL');
  if(args.has('--agent') && !['mock','live'].includes(args.get('--agent')))throw new Error('AGENT_MODE_INVALID');
  if(args.has('--repair') && !['mock','live'].includes(args.get('--repair')))throw new Error('REPAIR_MODE_INVALID');
  if(args.has('--repair') && args.has('--fixtures') && (args.get('--repair')!=='live' || args.get('--agent')!=='live'))throw new Error('EXTERNAL_REPAIR_REQUIRES_LIVE_DIAGNOSIS');
  if(args.get('--repair')==='live' && args.get('--agent')==='mock')throw new Error('LIVE_REPAIR_REQUIRES_LIVE_DIAGNOSIS');

  return args;
}

export async function runEvaluation(argv,{env=process.env,fetcher=globalThis.fetch,outDirectory='evidence',onLine=console.log}={}) {
  const args=parseArgs(argv);
  const development=!args.has('--fixtures');
  const dataset=development?'development':'external';
  const mode=args.get('--agent')??args.get('--repair')??null;
  const repairMode=args.get('--repair')??(development&&mode==='live'?'live':null);
  const cacheRoot=env.LOCALAPPDATA ? resolve(env.LOCALAPPDATA,'hermes','cache','scratch') : resolve(root,'evidence');
  const reserve=localReserve(cacheRoot);
  const provider=mode==='mock'?mockProvider:mode==='live'?openAIProvider({env,reserve,fetcher}):null;
  const repairResponses=[];
  const liveRepairProvider=repairMode==='live'?makeRepairProvider({env,reserve,fetcher,onResponse:row=>repairResponses.push(row)}):null;
  const repairProvider=repairMode==='mock'?mockDevelopmentRepairProvider:liveRepairProvider;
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
  let server,browser,page,log,path,stage,recorded=0;
  const totals={collector:{expected:0,detected:0,falsePositives:0},baseline:{expected:0,detected:0,falsePositives:0}};
  const agentTotals={pagesAvailable:0,accurate:0,falsePositives:0,classificationMismatch:0,verified:0,taskRecovered:0};
  const repairTotals={expected:0,recorded:0,verified:0,taskRecovered:0,providerResponses:0,confirmedPairs:0,pairStatuses:{},reasons:{}};
  let repairUnavailable=false;
  const write=async row=>{await log.writeFile(JSON.stringify(row)+'\n');await log.sync();};
  try {
    // Validate external roots/docs before building or opening a browser.
    const scratch=env.LOCALAPPDATA ? cacheRoot : (env.TMPDIR || resolve('evidence'));
    await mkdir(scratch,{recursive:true});
    stage=await mkdtemp(resolve(scratch,'fixproof-runtime-'));
    server=await serve({fixtures,documents:scorer.plan.map(({fixture})=>fixture),dist:resolve(stage,'dist')});
    // Stage an immutable per-run copy of the public collector/dependencies. The
    // normal UI build can rebuild shared dist independently while this runs.
    await mkdir(resolve(stage,'dist'),{recursive:true});
    await cp(resolve(root,'site/collector.js'),resolve(stage,'dist/collector.js'));
    if (development) await cp(resolve(root,'fixtures'),resolve(stage,'dist/fixtures'),{recursive:true});
    if(repairMode) for(const asset of repairAssets) await cp(resolve(root,'site',asset),resolve(stage,'dist',asset));
    await cp(require.resolve('axe-core/axe.min.js'),resolve(stage,'dist/axe.min.js'));
    await build({stdin:{contents:'export {computeAccessibleName,computeAccessibleDescription,getRole} from "dom-accessibility-api";',resolveDir:root},
      bundle:true,format:'esm',outfile:resolve(stage,'dist/dom-accessibility.js')});
    const files=['scripts/eval.mjs','scripts/local.mjs','scripts/scenarios.mjs','scripts/score.mjs','package-lock.json','dist/collector.js','dist/axe.min.js','dist/dom-accessibility.js'];
    files.push('scripts/dev-eval.mjs','agent/repair-transport.mjs','agent/core.mjs');
    if(mode)files.push('RUBRIC.md');
    if(repairMode)files.push(...repairAssets.map(asset=>`dist/${asset}`));
    if (development) files.push('dist/fixtures/fixture.js',...scorer.plan.map(({fixture})=>`dist/fixtures/${fixture}`));
    const runtimeSha256=Object.fromEntries(await Promise.all([...new Set(files)].map(async path=>[path,digest(await readFile(resolve(path.startsWith('dist/')?stage:root,path)))])));
    browser=await chromium.launch({
      args:['--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
      proxy:{server:server.url,bypass:['<-loopback>',new URL(server.url).host].join(',')},
    });
    page=await browser.newPage({serviceWorkers:'block',acceptDownloads:false});
    if(development) await mkdir(outDirectory,{recursive:true});
    path=out ?? resolve(outDirectory,`eval-${dataset}-${randomUUID()}.jsonl`);
    log=await open(path,'wx');
    await write({type:'run',version:2,dataset,date:new Date().toISOString(),sourceCommit,preregistration:scorer.preregistration,manifestSha256:scorer.manifestSha256,runtimeSha256,chromium:browser.version(),mode:mode?`AGENT_${mode.toUpperCase()}`:'LOCAL_COLLECTION_ONLY',mockBenchmarkEligible:mode==='mock'?false:null,...(repairMode?{repairMode,repairBenchmarkEligible:false}:{})});
    for (const {key,fixture} of scorer.plan) {
      let raw,score,agent,agentMetrics,recheck,repair;
      try {
        raw=await runFixture(page,server.url,key,{fixture,external:!development});
        score=scorer.score(key,raw);
        if(mode){
          let recheckRaw;
          agent=await runAgent({raw,rubric,provider,reprobe:async({steps})=>{
            const fresh=await runFixture(page,server.url,key,{fixture,external:!development,requested:steps});
            recheckRaw=fresh;
            recheck={findings:fresh.findings,requested:steps,performed:fresh.observations.filter(x=>x.planned),coverage:fresh.coverage};
            return fresh.findings;
          }});
          if(repairMode){
            const start=repairResponses.length;
            repair=await runDevelopmentRepair({browser,base:server.url,fixture,external:!development,
              raw,recheck:recheckRaw,agent,provider:async request=>{
              const receiptStart=repairResponses.length;
              const output=await repairProvider(request);
              if(repairMode==='live' && repairResponses.length!==receiptStart+1)throw new Error('MODEL_RESPONSE_UNACCOUNTED');
              return output;
            }});
            repair.verifiedConfirmedPairs=creditDevelopmentRepair(agent,repair);
            repair.providerResponses=repairResponses.slice(start);
            const eligible=repair.attempts.filter(attempt=>attempt.eligible);
            repairTotals.expected+=eligible.length;
            repairTotals.recorded+=eligible.filter(attempt=>attempt.stage!=='baseline').length;
            repairTotals.verified+=repair.verifiedConfirmedPairs.length;
            repairTotals.taskRecovered+=repair.recoveredTaskCount;
            repairTotals.confirmedPairs+=repair.pairStatuses.length;
            for(const {status,reason} of repair.pairStatuses){
              repairTotals.pairStatuses[status]=(repairTotals.pairStatuses[status]??0)+1;
              repairTotals.reasons[reason]=(repairTotals.reasons[reason]??0)+1;
            }
            repairTotals.providerResponses+=repair.providerResponses.length;
            repairUnavailable||=repair.status==='unavailable';
          }
          agentMetrics=scorer.agentScore(key,agent);
          if(repair&&agentMetrics.status==='ok') agentMetrics.taskRecovered=repair.recoveredTaskCount;
          if(agentMetrics.status==='ok'){
            agentTotals.pagesAvailable++;
            for(const metric of ['accurate','falsePositives','classificationMismatch','verified','taskRecovered'])agentTotals[metric]+=agentMetrics[metric];
          }
        }
      } catch(error) {
        await write({type:'page-error',key,fixture,error:String(error)});
        onLine(`${key} collection/scoring failed`);
        continue;
      }
      await write({type:'page',key,fixture,...score,raw,...(mode?{agent,agentMetrics,recheck}: {}),...(repairMode?{repair}: {})});
      for (const [arm,values] of Object.entries(totals)) for (const metric of Object.keys(values)) values[metric]+=score[arm][metric];
      recorded++;
      onLine(`${key} collector=${score.collector.detected}/${score.collector.expected} axe=${score.baseline.detected}/${score.baseline.expected}${mode?` agent-${mode}=${agentMetrics.accurate??'unavailable'} fp=${agentMetrics.falsePositives??'unavailable'} verified=${agentMetrics.verified??'unavailable'} taskRecovered=${agentMetrics.taskRecovered??'unavailable'} denied=${agent.rejectedSteps} errors=${agent.errors.join(',')||'-'}${mode==='mock'?' (smoke only)':''}`:''}${repair?` repair-${repairMode}=${repair.status} (${repair.reason})`:''}`);
    }
    let sourceIntegrity='verified';
    try {
      if (digest(await readFile(manifestPath))!==scorer.manifestSha256) throw new Error('MANIFEST_CHANGED');
      await server.verifySources();
      if (development) for (const [path,hash] of Object.entries(runtimeSha256)) {
        if (path.startsWith('dist/fixtures/')&&digest(await readFile(resolve(root,path.slice(5))))!==hash) throw new Error('DEVELOPMENT_FIXTURE_CHANGED');
      }
    } catch { sourceIntegrity='failed'; }
    const ok=recorded===scorer.plan.length&&(!mode||agentTotals.pagesAvailable===scorer.plan.length)&&!repairUnavailable&&sourceIntegrity==='verified';
    await write({type:'complete',dataset,status:ok?'ok':'partial',recorded,expected:scorer.plan.length,totals,sourceIntegrity,...(mode?{agentMode:mode,agentTotals}:{}),...(repairMode?{repairMode,repairTotals}:{}),externalSha256:Object.fromEntries(server.externalSha256)});
    return {path,ok};
  } finally {
    try { await browser?.close(); }
    finally {
      try { await server?.close(); }
      finally {
        try { await log?.close(); }
        finally { if (stage) await rm(stage,{recursive:true,force:true,maxRetries:3}); }
      }
    }
    if (path) onLine(`JSONL ${path}`);
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  await runEvaluation(process.argv.slice(2)).then(({ok})=>{if(!ok)process.exitCode=1;},error=>{console.error(error.message);process.exitCode=1;});
}
