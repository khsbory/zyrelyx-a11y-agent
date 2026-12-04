import { mkdir, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openRepairFixture } from './local.mjs';

const checks={form:new Set(['field-name','error-focus','error-description','invalid-state']),
  dialog:new Set(['dialog-name','dialog-entry','dialog-trap','dialog-return'])};
const id=({check,target})=>JSON.stringify([check,target]);
const pair=({check,target})=>({check,target});
const uniquePairs=rows=>[...new Map(rows.map(row=>[id(row),row])).values()];
const genericChecks=new Set(['expanded-state','pressed-state','status-live','status-hidden','keyboard-toggle']);
const empty=(status,extra)=>({status,eligible:false,verified:false,taskRecovered:false,verifiedPairs:[],...extra});

export const localReserve=cacheRoot=>async cap=>{
  const folder=resolve(cacheRoot,'fixproof-model-budget',new Date().toISOString().slice(0,10));
  await mkdir(folder,{recursive:true});
  for(let slot=1;slot<=cap;slot++){
    try { const handle=await open(resolve(folder,`${slot}.slot`),'wx'); await handle.close(); return true; }
    catch(error) { if(error.code!=='EEXIST') throw error; }
  }
  return false;
};

export async function mockDevelopmentRepairProvider({kind,evidence:{nodes,findings},task}){
  const operations=[];
  const add=(op,target,related=null,value=null)=>operations.push({op,target,related,value});
  const has=check=>findings.some(row=>row.check===check);
  if(kind==='form'){
    const label=nodes.find(node=>node.purposes?.includes('label'))?.selector;
    if(label && has('field-name')) add('linkLabel',task.field,label);
    if(task.error&&(has('invalid-state')||has('error-description'))) add('markInvalidAndDescribe',task.field,task.error);
    if(has('error-focus')) add('focusFirstInvalidOnSubmit',task.form);
  } else if(kind==='modal') add('dialogize',task.container,task.opener,task.title);
  return {operations};
}

export function creditDevelopmentRepair(agent,repair){
  const proofs=new Map();
  for(const attempt of repair.attempts??[repair]){
    if(attempt.verified!==true) continue;
    const grounded=new Set(attempt.grounded.map(id));
    for(const row of attempt.verifiedPairs) if(grounded.has(id(row))){
      proofs.set(id(row),attempt.taskRecovered===true||proofs.get(id(row))===true);
    }
  }
  return uniquePairs((agent.confirmed??[]).filter(row=>proofs.has(id(row))).map(row=>{
    row.verified=true;
    row.taskRecovered=proofs.get(id(row));
    return pair(row);
  }));
}

async function call(page,kind,action,proposal,grounds){
  let timer;
  const evaluation=page.evaluate(async ({kind,action,proposal,grounds})=>{
    const doc=document.querySelector('iframe').contentDocument;
    if(action==='apply') return window.repairEdit.apply();
    if(['collect','prepare','rollback','check','begin','end','abort'].includes(action)){
      if(kind==='generic'){
        const {collectGenericRepair,prepareGenericRepair,checkGenericRepair,beginGenericRepairProbe}=await import('/generic-repair.js');
        const collect=()=>collectGenericRepair(doc,grounds);
        if(action==='collect') return collect();
        if(action==='check') return checkGenericRepair(doc,grounds,proposal);
        if(action==='rollback'){ window.repairEdit.rollback(); return collect(); }
        if(action==='begin'){window.repairProbe=beginGenericRepairProbe(doc,proposal.target,proposal.action,grounds);return;}
        if(action==='end'||action==='abort'){
          const probe=window.repairProbe;
          delete window.repairProbe;
          return probe?.[action]();
        }
        window.repairEdit=prepareGenericRepair(doc,proposal,grounds);
      } else {
        const {collectRepair,prepareRepair,checkRepair}=await import('/dev-repair.js');
        const collect=()=>collectRepair(doc,kind,grounds?.hints);
        if(action==='collect') return collect();
        if(action==='check') return checkRepair(doc,kind);
        if(action==='rollback'){ window.repairEdit.rollback(); return collect(); }
        window.repairEdit=prepareRepair(doc,kind,proposal,grounds);
      }
      return window.repairEdit.diff;
    }
    const {snapshotFixture,activeSelector}=await import('/collector.js');
    if(action==='active') return activeSelector(doc);
    const {findings,axe=[]}=await snapshotFixture(doc);
    return [...findings.map(({check,target})=>({source:'collector',check,target})),
      ...axe.flatMap(({id:check,nodes})=>nodes.map(({target})=>({source:'axe',check,target})))];
  },{kind,action,proposal,grounds});
  try { return await Promise.race([evaluation,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('REPAIR_EVALUATION_TIMEOUT')),6000);
  })]); } finally { clearTimeout(timer); }
}

async function keyboardRun({page,frame},kind,task,hints,repaired=false){
  const scan=()=>call(page,kind,'scan');
  const collect=()=>call(page,kind,'collect',null,{hints});
  const audit={initial:await scan()};
  const key=value=>page.keyboard.press(value);
  const active=()=>call(page,kind,'active');
  const focused=selector=>frame.evaluate(target=>document.activeElement?.matches(target)&&document.hasFocus(),selector);
  const visible=selector=>frame.locator(selector).isVisible();
  const reach=async selector=>{
    for(let i=0;i<=24;i++){
      if(await focused(selector)) return true;
      if(i<24) await key('Tab');
    }
    return false;
  };
  const probe={started:false};
  let observation;
  const finish=async()=>{
    audit.active??=await scan();
    audit.finished=await scan();
    return {audit,probe,observation:observation??await collect()};
  };
  if(kind==='form'){
    if(!(await reach(task.field))) return finish();
    const type=async value=>{
      if(typeof value!=='string') return;
      await key('ControlOrMeta+a');
      if(value==='') await key('Backspace');
      else await page.keyboard.insertText(value);
    };
    await type(task.invalid);
    if(!(await reach(task.submit))) return finish();
    probe.started=true;
    await key('Enter');
    probe.submission='trusted-keyboard';
    if(!repaired&&!(await visible(task.error))){
      // The sandbox can suppress native submission before submit fires. This
      // inert baseline-only event is never used as recovered-task evidence.
      const dispatched=await frame.evaluate(({form,submit})=>{
        const button=document.querySelector(submit),owner=document.querySelector(form);
        if(!owner||!button||document.activeElement!==button||button.form!==owner||
          (!owner.noValidate&&!button.formNoValidate&&[...owner.elements].some(x=>x.willValidate&&!x.validity.valid))) return false;
        owner.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:button}));
        return true;
      },task);
      if(dispatched) probe.submission='inert-baseline-submit';
    }
    probe.focusAfterInvalid=await active();
    probe.errorVisible=await visible(task.error);
    audit.active=await scan();
    observation=await collect();
    if(await reach(task.field)){
      await type(task.valid);
      if(await reach(task.submit)){
        await key('Enter');
        probe.corrected=true;
        probe.errorVisibleAfterCorrection=await visible(task.error);
      }
    }
    return finish();
  }
  if(!(await reach(task.opener))) return finish();
  probe.started=true;
  await key('Enter');
  probe.entry=await active();
  probe.opened=await visible(task.container);
  audit.active=await scan();
  observation=await collect();
  if(probe.opened&&(repaired ? await focused(task.first) : await reach(task.first))){
    await key('Shift+Tab');
    probe.wrapBackward=await active();
    if(repaired ? await focused(task.last) : await reach(task.last)){
      await key('Tab');
      probe.wrapForward=await active();
    }
  }
  if(probe.opened&&(task.close ? await reach(task.close) : await focused(task.first))){
    await key(task.close ? 'Enter' : 'Escape');
    probe.closeReturn=await active();
    probe.closed=!(await visible(task.container));
  }
  return finish();
}

function auditChanges(before,after){
  return Object.keys(before).flatMap(state=>{
    const old=new Set(before[state].map(row=>JSON.stringify(row)));
    return after[state].filter(row=>!old.has(JSON.stringify(row))).map(row=>({state,...row}));
  });
}

async function staticRun({page},kind){
  return {audit:{initial:await call(page,kind,'scan')}};
}

async function genericActivation({page,frame},trigger,grounds){
  const kind='generic';
  if(!trigger||!['pointer','Enter','Space'].includes(trigger.action)) throw new Error('GENERIC_REPAIR_UNSAFE_PROBE');
  const node=frame.locator(trigger.target);
  if(trigger.action!=='pointer') await node.focus();
  await call(page,kind,'begin',trigger,grounds);
  let probe;
  try {
    if(trigger.action==='pointer') await node.click();
    else await page.keyboard.press(trigger.action);
    await new Promise(resolve=>setTimeout(resolve,120));
    probe=await call(page,kind,'end');
  } finally { if(!probe) await call(page,kind,'abort').catch(()=>{}); }
  return probe;
}

async function genericRun(state,grounds){
  const {audit}=await staticRun(state,'generic');
  const count=grounds.op==='setPressed'?2:1;
  const probes=[];
  for(let i=0;i<count;i++){
    const probe=await genericActivation(state,grounds.trigger,grounds);
    probes.push(probe);
    audit[`active${i}`]=[...await call(state.page,'generic','scan'),...(probe.findings??[]).map(row=>({source:'activation',...pair(row)}))];
  }
  return {audit,probes};
}

const namingOps=new Set(['linkLabel','setAccessibleName']);
const formGap=task=>!task.error?'FORM_ERROR_SOURCE_UNGROUNDED':!task.submit?'FORM_SUBMIT_UNGROUNDED':
  typeof task.invalid!=='string'?'FORM_INVALID_SAMPLE_UNAVAILABLE':typeof task.valid!=='string'?'FORM_VALID_SAMPLE_UNAVAILABLE':null;

async function attemptRepair(lease,{kind,rows,hints},provider){
  const isGeneric=kind==='generic';
  let baselinePage,repairedPage,baseline,proposal,diff,repaired,attempted,eligible=false,stage='baseline';
  let grounded=[], grounds, taskKey, gap;
  let applied=false;
  const details=()=>({kind,grounded,eligible,stage,baseline,proposal,diff,repaired,attempted,taskKey,gap});
  const unsupported=reason=>empty('unsupported',{...details(),reason});
  try {
    baselinePage=await openRepairFixture(lease);
    const collectArgs=isGeneric ? {finding:rows[0],observations:hints.observations} : {hints};
    if(isGeneric&&rows[0].check==='pressed-state'&&hints.observations.some(row=>row.target===rows[0].target&&row.action==='pointer')){
      // Computed style is not part of the independent collector's snapshot.
      // Reproduce only an already-observed action twice in a disposable context.
      const witness=await openRepairFixture(lease);
      try {
        const trigger={target:rows[0].target,action:'pointer'};
        const first=await genericActivation(witness,trigger,null);
        const second=await genericActivation(witness,trigger,null);
        collectArgs.observations=[first,second,...hints.observations];
      } finally { await witness.close(); }
    }
    const initial=await call(baselinePage.page,kind,'collect',null,collectArgs);
    const {task}=initial;
    let staticOnly=isGeneric;
    if(isGeneric){
      if(initial.reason) return unsupported(initial.reason);
      if(!initial.nodes.some(node=>node.selector===rows[0].target)) return unsupported('GENERIC_TARGET_UNGROUNDED');
      grounds={...initial,...collectArgs};
      baseline=await genericRun(baselinePage,grounds);
      if(!baseline.probes.every(probe=>probe.generic?.trusted===true)) return unsupported('GENERIC_BASELINE_NOT_REPRODUCED');
    } else {
      if(!task||(kind==='form'?task.field:task.container)!==rows[0].target)
        return unsupported(initial.reason??(kind==='form'?'FORM_TASK_UNGROUNDED':'MODAL_TASK_UNGROUNDED'));
      gap=kind==='form'&&formGap(task);
      if(!gap){
        baseline=await keyboardRun(baselinePage,kind,task,hints);
        if(kind==='form'&&!(baseline.probe.started&&baseline.probe.errorVisible)) gap='FORM_INVALID_ERROR_NOT_REPRODUCED';
        if(kind==='dialog'&&!baseline.probe.opened) return unsupported('MODAL_KEYBOARD_OPEN_NOT_REPRODUCED');
      }
      if(gap){
        if(!rows.some(row=>row.check==='field-name')) return unsupported(gap);
        if(!initial.nodes.some(node=>node.purposes?.includes('label')&&(node.text||node.name)))
          return unsupported('FORM_NAME_SOURCE_UNGROUNDED');
        staticOnly=true;
        baseline=await staticRun(baselinePage,kind);
        if(!baseline.audit.initial.some(row=>row.source==='collector'&&row.check==='field-name'&&row.target===task.field))
          return unsupported('FORM_NAME_BASELINE_NOT_REPRODUCED');
      }
      const nodes=baseline.observation?.nodes?.length ? baseline.observation.nodes : initial.nodes;
      grounds={nodes,task,hints};
      taskKey=JSON.stringify(kind==='form'?[kind,task.form,task.field,task.submit]:[kind,task.container,task.opener]);
    }
    await baselinePage.close();
    baselinePage=undefined;
    const nodes=new Map();
    for(const node of grounds.nodes) nodes.set(node.selector,{...nodes.get(node.selector),...node});
    const selectors=new Set(nodes.keys());
    const findings=uniquePairs((isGeneric?rows:staticOnly?rows.filter(row=>row.check==='field-name'):
      [...hints.findings,...initial.findings,...(baseline.observation?.findings??[]),...rows])
      .filter(row=>row.target===rows[0].target&&selectors.has(row.target)).map(pair));
    if(!findings.length) return unsupported('REPAIR_FINDING_TARGET_UNGROUNDED');
    grounded=rows.filter(row=>findings.some(finding=>id(row)===id(finding))).map(pair);
    eligible=true;
    stage='proposal';
    // Raw observations and form samples are used only inside the local lease.
    proposal=await provider({kind:kind==='dialog'?'modal':kind,evidence:{nodes:[...nodes.values()],findings},
      task:kind==='form'?{...task,valid:null,invalid:null}:task});
    if(!proposal||!Array.isArray(proposal.operations)) throw new Error('MODEL_SCHEMA');
    if(!proposal.operations.length) return empty('abstained',{...details(),reason:'MODEL_ABSTAINED'});
    stage='prepare';
    const nameOnly=kind==='form'&&proposal.operations.every(row=>namingOps.has(row.op));
    if(staticOnly&&!isGeneric&&!nameOnly) throw new Error('REPAIR_PROPOSAL_DENIED');
    repairedPage=await openRepairFixture(lease);
    diff=await call(repairedPage.page,kind,'prepare',proposal,grounds);
    stage='apply';
    await call(repairedPage.page,kind,'apply');
    applied=true;
    stage='retest';
    repaired=isGeneric ? await genericRun(repairedPage,grounds) : staticOnly ? await staticRun(repairedPage,kind) :
      await keyboardRun(repairedPage,kind,task,hints,true);
    attempted=await call(repairedPage.page,kind,'check',isGeneric?{before:baseline.probes,after:repaired.probes}:null,grounds);
    const newIssues=auditChanges(baseline.audit,repaired.audit);
    const confirmed=new Set(grounded.map(id));
    const verifiedPairs=uniquePairs((attempted.verifiedPairs??[]).filter(row=>confirmed.has(id(row))&&
      (!nameOnly||row.check==='field-name')).map(pair));
    const taskRecovered=!staticOnly&&attempted.taskRecovered===true;
    const passed=isGeneric ? attempted.verified===true : nameOnly ? !attempted.newIssues?.length :
      attempted.verified===true&&taskRecovered;
    if(newIssues.length||!passed||!verifiedPairs.length){
      stage='rollback';
      const final=await call(repairedPage.page,kind,'rollback',null,grounds);
      const finalAudit=await call(repairedPage.page,kind,'scan');
      return empty('not-verified',{...details(),newIssues,final,finalAudit,
        reason:newIssues.length?'REPAIR_INTRODUCED_FINDINGS':attempted.reason??(!passed?'REPAIR_PROOF_INCOMPLETE':'REPAIR_PAIR_NOT_VERIFIED')});
    }
    return {...details(),newIssues,status:'verified',reason:'REPAIR_VERIFIED',verified:true,
      taskRecovered:isGeneric?'n/a':taskRecovered,verifiedPairs};
  } catch(error) {
    const code=/\b((?:MODEL|REPAIR|BOUNDED|GENERIC_REPAIR)_[A-Z0-9_]+)\b/.exec(error?.message)?.[1];
    const rejected=stage==='prepare'&&(code==='REPAIR_PROPOSAL_DENIED'||code?.startsWith('GENERIC_REPAIR_'));
    const final=applied&&stage!=='rollback' ? await call(repairedPage.page,kind,'rollback',null,grounds).catch(()=>undefined) : undefined;
    const reason=code??(stage==='proposal'?'MODEL_ERROR':'REPAIR_BROWSER_ERROR');
    return empty(rejected?'rejected':'unavailable',{...details(),error:reason,reason,final});
  } finally { await Promise.all([baselinePage?.close(),repairedPage?.close()]); }
}

export async function runDevelopmentRepair({browser,base,fixture,external=false,raw,recheck,agent,provider}){
  if(agent?.status!=='ok') return empty('diagnostic-unavailable',{reason:'DIAGNOSTIC_UNAVAILABLE',pairStatuses:[],attempts:[],recoveredTaskCount:0});
  const confirmed=uniquePairs((agent.confirmed??[]).map(pair));
  if(!confirmed.length) return empty('not-applicable',{reason:'NO_CONFIRMED_FINDINGS',pairStatuses:[],attempts:[],recoveredTaskCount:0});
  const observations=[...(raw?.observations??[]),...(recheck?.observations??[])];
  const independent=uniquePairs([...(recheck?.findings??[]),...(raw?.findings??[])]);
  const byId=new Map(independent.map(row=>[id(row),row]));
  const pairStatuses=new Map(), groups=new Map(), attempts=[];
  const lease={browser,base,fixture,external};
  function status(row,state,reason,extra){ pairStatuses.set(id(row),{...pair(row),status:state,reason,...extra}); }
  function add(kind,row){
    const key=JSON.stringify([kind,kind==='generic'?row.check:null,row.target]);
    if(!groups.has(key)) groups.set(key,{kind,rows:[]});
    groups.get(key).rows.push(row);
  }
  for(const row of confirmed){
    const exact=byId.get(id(row));
    if(!exact){ status(row,'unsupported','NO_INDEPENDENT_FINDING'); continue; }
    const kind=Object.keys(checks).find(candidate=>checks[candidate].has(row.check));
    if(kind||genericChecks.has(row.check)) add(kind??'generic',exact);
    else status(row,'unsupported','NO_ELIGIBLE_REPAIR_MAPPING');
  }
  const run=async(kind,rows)=>{
    const findings=kind==='generic'?rows:independent.filter(row=>row.target===rows[0].target&&checks[kind].has(row.check));
    const attempt=await attemptRepair(lease,{kind,rows,hints:{findings,observations}},provider);
    const index=attempts.push(attempt)-1;
    for(const row of rows){
      const verified=attempt.verifiedPairs.some(result=>id(result)===id(row));
      const unsupported=attempt.gap&&row.check!=='field-name';
      const state=verified?'verified':unsupported?'unsupported':attempt.verified?'not-verified':attempt.status;
      const reason=verified?'REPAIR_VERIFIED':unsupported?attempt.gap:attempt.verified?'REPAIR_PAIR_NOT_VERIFIED':attempt.reason;
      status(row,state,reason,{attempt:index,taskRecovered:verified?attempt.taskRecovered:false});
    }
  };
  for(const {kind,rows} of groups.values()) await run(kind,rows);
  const verifiedPairs=uniquePairs(attempts.flatMap(attempt=>attempt.verifiedPairs));
  const recoveredTaskCount=new Set(attempts.filter(attempt=>attempt.taskRecovered===true).map(attempt=>attempt.taskKey)).size;
  const summary=attempts.find(attempt=>attempt.status==='unavailable')??attempts.find(attempt=>attempt.verified)??attempts[0];
  const pairs=confirmed.map(row=>pairStatuses.get(id(row)));
  const state=summary?.status==='unavailable'?'unavailable':verifiedPairs.length&&pairs.some(row=>row.status!=='verified')?'partially-verified':
    summary?.status??'unsupported';
  const reason=state==='partially-verified'?'REPAIR_PARTIAL':summary?.reason??(pairs.length===1?pairs[0].reason:'NO_ELIGIBLE_REPAIR_MAPPING');
  return {...summary,status:state,reason,attempts,pairStatuses:pairs,verifiedPairs,
    grounded:uniquePairs(attempts.flatMap(attempt=>attempt.grounded)),eligible:attempts.some(attempt=>attempt.eligible),
    verified:verifiedPairs.length>0,taskRecovered:recoveredTaskCount>0?true:verifiedPairs.length&&attempts.some(attempt=>attempt.verified&&attempt.taskRecovered==='n/a')?'n/a':false,recoveredTaskCount};
}
