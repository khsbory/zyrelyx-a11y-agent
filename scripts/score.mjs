import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { safeFixturePath } from './local.mjs';

export const digest=data=>createHash('sha256').update(data).digest('hex');
export const developmentFile='development-manifest.json';
export function git(cwd,...args) {
  const result=spawnSync('git',args,{cwd,encoding:'utf8'});
  if (result.status!==0) throw new Error(`GIT_${args[0]}_FAILED`);
  return result.stdout;
}
const record=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const identifier=value=>typeof value==='string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const targetSelector=value=>typeof value==='string' && value.length<=512 && !!value && value===value.trim();
const pair=({check,target})=>JSON.stringify([check,target]);
const mapping=({rule,target})=>JSON.stringify([rule,target]);
const identity=({check,target})=>({check,target});
const validDefect=row=>record(row) && identifier(row.check) && targetSelector(row.target);

export async function loadScorer({cwd,manifestPath,development}) {
  const raw=await readFile(manifestPath);
  let preregistration=null;
  if (development) {
    preregistration=git(cwd,'log','--format=%H','--diff-filter=A','HEAD','--',developmentFile).trim();
    if (!/^[a-f0-9]{40,64}$/.test(preregistration) ||
        git(cwd,'show',`${preregistration}:${developmentFile}`).replaceAll('\r\n','\n')!==raw.toString('utf8').replaceAll('\r\n','\n')) throw new Error('PREREGISTRATION_MISMATCH');
  }
  const manifest=JSON.parse(raw.toString('utf8'));
  if (manifest?.version!==2 || !record(manifest.pages) || !Object.keys(manifest.pages).length) throw new Error('INVALID_MANIFEST_V2');
  const pages=new Map();
  for (const [key,spec] of Object.entries(manifest.pages)) {
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(key) || !record(spec) || !safeFixturePath(spec.fixture) || !Array.isArray(spec.defects) || !spec.defects.every(validDefect)) throw new Error('INVALID_MANIFEST_PAGE');
    const maps=spec.axeMap===undefined ? [] : spec.axeMap;
    if (!Array.isArray(maps) || !maps.every(row=>validDefect(row) && identifier(row.rule))) throw new Error('INVALID_MANIFEST_AXE_MAP');
    if (new Set(spec.defects.map(pair)).size!==spec.defects.length || new Set(maps.map(mapping)).size!==maps.length) throw new Error('DUPLICATE_MANIFEST_ROW');
    pages.set(key,{fixture:spec.fixture,expected:spec.defects.map(identity),maps:new Map(maps.map(row=>[mapping(row),identity(row)]))});
  }
  return {
    preregistration,manifestSha256:digest(raw),
    plan:[...pages].map(([key,spec])=>({key,fixture:spec.fixture})),
    agentScore(key,agent) {
      const {expected}=pages.get(key);
      if(agent.status!=='ok')return {status:agent.status,accurate:null,falsePositives:null,classificationMismatch:null,verified:null,taskRecovered:null};
      const scored=match(expected,agent.confirmed);
      const mismatch=agent.hypotheses.filter(h=>expected.some(e=>e.target===h.target)&&!expected.some(e=>pair(e)===pair(h)));
      return {status:'ok',accurate:scored.detected,falsePositives:scored.falsePositives,classificationMismatch:mismatch.length,verified:agent.confirmed.filter(x=>x.verified).length,taskRecovered:agent.confirmed.filter(x=>x.taskRecovered).length,failures:scored.failures,unconfirmed:agent.unconfirmed.length};
    },
    score(key,raw,agent) {
      const {expected,maps}=pages.get(key);
      const mapped=[];
      const unmapped=[];
      for (const {state,opener,activation,violations} of raw.axe) for (const {id:rule,impact,nodes} of violations) for (const {target,summary} of nodes) {
        const match=Array.isArray(target) && target.length===1 && typeof target[0]==='string' ? maps.get(mapping({rule,target:target[0]})) : null;
        if (match) mapped.push(match);
        else unmapped.push({state,opener,activation,rule,impact,target,summary});
      }
      const probeFindings=agent?.status==='ok'?agent.confirmed.filter(row=>row.provenance?.source==='agent-probe'):[];
      return {collector:match(expected,raw.findings),baseline:{...match(expected,mapped),unmapped},
        ...(agent?{hybrid:match(expected,[...raw.findings,...probeFindings])}:{})};
    },
  };
}
function match(expected,observed) {
  const answer=new Map(expected.map(row=>[pair(row),row]));
  const unique=new Map(observed.map(row=>[pair(row),identity(row)]));
  const hits=[...unique].filter(([id])=>answer.has(id)).map(([,row])=>row);
  const unexpected=[...unique].filter(([id])=>!answer.has(id)).map(([,row])=>row);
  return {expected:answer.size,detected:hits.length,verified:null,falsePositives:unexpected.length,hits,unexpected,failures:expected.filter(row=>!unique.has(pair(row)))};
}
