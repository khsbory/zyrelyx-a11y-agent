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
import { creditDevelopmentRepair, localReserve, mockDevelopmentRepairProvider, runRepair } from './repair-runtime.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(import.meta.url);
const allowedFlags=new Set(['--fixtures','--manifest','--out','--agent','--repair']);
const repairAssets=['repair.js','generic-repair.js'];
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

function tally(rows) {
  const counts=new Map();
  for(const {status} of rows) counts.set(status,(counts.get(status)??0)+1);
  return Object.fromEntries(counts);
}

const emptyProbeTotals=()=>({returned:0,accepted:0,rejected:0,executed:0,corroborated:0,skipped:0,errors:0});

export function summarizeRepairs(repairs,expected) {
  const pages=tally(repairs);
  const pairs=repairs.flatMap(repair=>repair.pairStatuses);
  const statuses=tally(pairs);
  const unavailable=(pages.unavailable??0)+(pages['diagnostic-unavailable']??0);
  const partiallyVerified=pages['partially-verified']??0;
  const verified=statuses.verified??0;
  const missing=expected-repairs.length;
  return {status:missing||unavailable||partiallyVerified?'partial':'ok',
    pages:{expected,recorded:repairs.length,missing,unavailable,partiallyVerified,statuses:pages},
    pairs:{confirmed:pairs.length,verified,unavailable:statuses.unavailable??0,notVerified:pairs.length-verified,statuses}};
}

export async function runEvaluation(argv,{env=process.env,fetcher=globalThis.fetch,outDirectory='evidence',onLine=console.log}={}) {
  const args=parseArgs(argv);
  const development=!args.has('--fixtures');
  const dataset=development?'development':'external';
  const mode=args.get('--agent')??args.get('--repair')??null;
  const repairMode=args.get('--repair')??(development&&mode==='live'?'live':null);
  if(!development&&(mode==='live'||repairMode==='live')&&env.FIXPROOF_TRUSTED_SYNTHETIC_EXTERNAL!=='1')
    throw new Error('EXTERNAL_LIVE_REQUIRES_TRUSTED_SYNTHETIC_FIXTURES');
  // Browser proof and transport receipts establish per-case results, not the
  // independence of a benchmark. External inputs and live-mode flags alone
  // cannot distinguish a frozen holdout and genuine dispatch from a test double.
  const repairScope=repairMode?{repairMode,repairBenchmarkEligible:false,repairBenchmarkReason:
    repairMode==='mock'?'MOCK_SMOKE_ONLY':fetcher!==globalThis.fetch?'INJECTED_TRANSPORT':
      development?'DEVELOPMENT_DATASET':'EXTERNAL_PROVENANCE_UNVERIFIED'}:{};
  const cacheRoot=env.LOCALAPPDATA ? resolve(env.LOCALAPPDATA,'hermes','cache','scratch') : resolve(root,'evidence');
  const reserveLocal=localReserve(cacheRoot);
  const localCap=env.FIXPROOF_LOCAL_BUDGET_CAP===undefined?100:Number(env.FIXPROOF_LOCAL_BUDGET_CAP);
  if(!Number.isInteger(localCap)||localCap<1||localCap>100)throw new Error('MODEL_BUDGET_GATE_REQUIRED');
  const reserve=cap=>reserveLocal(Math.min(localCap,cap));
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
  if(mode) totals.hybrid={expected:0,detected:0,falsePositives:0};
  const agentTotals={pagesAvailable:0,accurate:0,falsePositives:0,classificationMismatch:0,verified:0,taskRecovered:0};
  let rulesFallbackPages=0;
  const probeTotals=emptyProbeTotals();
  const repairTotals={expected:0,recorded:0,verified:0,taskRecovered:0,providerResponses:0,confirmedPairs:0,pairStatuses:{},reasons:{}};
  let firstVerified=0,retryVerified=0;
  let verifiedManifestPairs=0;
  const repairs=[];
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
    files.push('scripts/repair-runtime.mjs','agent/repair-transport.mjs','agent/core.mjs');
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
    await write({type:'run',version:2,dataset,date:new Date().toISOString(),sourceCommit,preregistration:scorer.preregistration,manifestSha256:scorer.manifestSha256,runtimeSha256,chromium:browser.version(),mode:mode?`AGENT_${mode.toUpperCase()}`:'LOCAL_COLLECTION_ONLY',mockBenchmarkEligible:mode==='mock'?false:null,...repairScope});
    for (const {key,fixture} of scorer.plan) {
      let raw,score,agent,agentMetrics,recheck,repair;
      try {
        raw=await runFixture(page,server.url,key,{fixture,external:!development});
        if(mode){
          let recheckRaw;
          agent=await runAgent({raw,rubric,provider,schemaFallback:mode==='live',reprobe:async({steps})=>{
            const fresh=await runFixture(page,server.url,key,{fixture,external:!development,requested:steps,corroborate:true});
            const receipts=fresh.performed;
            const performed=receipts.filter(row=>row.action!==undefined);
            const corroborated=performed.filter(row=>row.status==='corroborated');
            const findings=[...fresh.findings,...corroborated.flatMap(row=>row.corroborated)];
            recheckRaw={...fresh,findings,observations:[...fresh.observations,...corroborated]};
            recheck={findings,ruleFindings:fresh.findings,requested:steps,performed,
              notPerformed:receipts.filter(row=>row.action===undefined),coverage:fresh.coverage};
            return recheck;
          }});
          if(repairMode){
            repair=await runRepair({browser,base:server.url,fixture,external:!development,
              raw,recheck:recheckRaw,agent,provider:async (request,onReceipt)=>{
              const receiptStart=repairResponses.length;
              try {
                const output=await repairProvider(request);
                if(repairMode==='live' && repairResponses.length!==receiptStart+1)throw new Error('MODEL_RESPONSE_UNACCOUNTED');
                return output;
              } finally { for(const receipt of repairResponses.slice(receiptStart)) onReceipt(receipt); }
            }});
            repair.verifiedConfirmedPairs=creditDevelopmentRepair(agent,repair);
          }
          agentMetrics=scorer.agentScore(key,agent);
          if(repair&&agentMetrics.status==='ok') agentMetrics.taskRecovered=repair.recoveredTaskCount;
          if(agentMetrics.status==='ok'){
            if(agent.diagnosticMode==='rules-fallback'){
              rulesFallbackPages++;
              Object.assign(agentMetrics,{accurate:null,falsePositives:null,classificationMismatch:null});
            }else{
              agentTotals.pagesAvailable++;
              for(const metric of ['accurate','falsePositives','classificationMismatch','verified','taskRecovered'])agentTotals[metric]+=agentMetrics[metric];
            }
          }
        }
        score=scorer.score(key,raw,agent);
      } catch(error) {
        await write({type:'page-error',key,fixture,error:String(error)});
        onLine(`${key} collection/scoring failed`);
        continue;
      }
      const pageProbes=agent?{
        returned:agent.returnedSteps,accepted:agent.steps.length,rejected:agent.rejectedSteps,
        executed:recheck?.performed.length??0,
        corroborated:recheck?.performed.filter(row=>row.status==='corroborated').length??0,
        skipped:recheck?.notPerformed.filter(row=>row.status==='skipped').length??0,
        errors:recheck?[...recheck.performed,...recheck.notPerformed].filter(row=>row.status==='error').length:0,
      }:null;
      const hitIds=new Set((score.hybrid?.hits??[]).map(({check,target})=>JSON.stringify([check,target])));
      const manifestRepairs=repair?.verifiedConfirmedPairs.filter(({check,target})=>hitIds.has(JSON.stringify([check,target])));
      await write({type:'page',key,fixture,...score,raw,...(mode?{agent,agentMetrics,recheck,probeTotals:pageProbes}: {}),
        ...(repair?{repair,repairRollup:{...summarizeRepairs([repair],1),verifiedManifestPairs:manifestRepairs.length,
          firstVerified:repair.firstVerified,retryVerified:repair.retryVerified},manifestRepairs}:{})});
      if(pageProbes) for(const [name,count] of Object.entries(pageProbes)) probeTotals[name]+=count;
      if(repair){
        verifiedManifestPairs+=manifestRepairs.length;
        firstVerified+=repair.firstVerified;
        retryVerified+=repair.retryVerified;
        repairs.push({status:repair.status,pairStatuses:repair.pairStatuses});
        const eligible=repair.attempts.filter(attempt=>attempt.attemptNumber===1&&attempt.eligible);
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
      }
      for (const [arm,values] of Object.entries(totals)) for (const metric of Object.keys(values)) values[metric]+=score[arm][metric];
      recorded++;
      onLine(`${key} collector=${score.collector.detected}/${score.collector.expected} axe=${score.baseline.detected}/${score.baseline.expected}${mode?` hybrid=${score.hybrid.detected}/${score.hybrid.expected} agent-${mode}=${agent.diagnosticMode==='rules-fallback'?'rules-fallback':agentMetrics.accurate??'unavailable'} fp=${agentMetrics.falsePositives??'n/a'} verified=${agentMetrics.verified??'unavailable'} taskRecovered=${agentMetrics.taskRecovered??'unavailable'} steps=${pageProbes.executed}/${pageProbes.accepted} denied=${agent.rejectedSteps} errors=${agent.errors.join(',')||'-'}${mode==='mock'?' (smoke only)':''}`:''}${repair?` repair-${repairMode}=${repair.status} (${repair.reason})`:''}`);
    }
    let sourceIntegrity='verified';
    try {
      if (digest(await readFile(manifestPath))!==scorer.manifestSha256) throw new Error('MANIFEST_CHANGED');
      await server.verifySources();
      if (development) for (const [path,hash] of Object.entries(runtimeSha256)) {
        if (path.startsWith('dist/fixtures/')&&digest(await readFile(resolve(root,path.slice(5))))!==hash) throw new Error('DEVELOPMENT_FIXTURE_CHANGED');
      }
    } catch { sourceIntegrity='failed'; }
    const repairRollup=repairMode?{...summarizeRepairs(repairs,scorer.plan.length),verifiedManifestPairs,firstVerified,retryVerified}:null;
    const ok=recorded===scorer.plan.length&&(!mode||agentTotals.pagesAvailable+rulesFallbackPages===scorer.plan.length)&&
      !probeTotals.errors&&!probeTotals.skipped&&!repairRollup?.pages.unavailable&&sourceIntegrity==='verified';
    await write({type:'complete',dataset,status:ok?'ok':'partial',recorded,expected:scorer.plan.length,totals,sourceIntegrity,...(mode?{agentMode:mode,agentTotals,probeTotals,rulesFallbackPages}:{}),...(repairMode?{...repairScope,repairTotals,repairRollup}:{}),externalSha256:Object.fromEntries(server.externalSha256)});
    for(const [label,arm] of [['Rules only','collector'],['Rules + agent','hybrid'],['axe','baseline']]) {
      const result=totals[arm];
      if(result) onLine(`${label}: ${result.detected}/${result.expected} exact, ${result.falsePositives} unmatched`);
    }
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
