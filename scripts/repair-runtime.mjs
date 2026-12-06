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
        const {collectRepair,prepareRepair,checkRepair}=await import('/repair.js');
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

async function keyboardRun({page,frame},kind,task,hints,repaired=false,observedField=null){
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
    // Retain the pre-interaction node; a selector can be reassigned to a
    // different control while appearing unchanged across snapshots.
    const field=observedField && await frame.evaluateHandle(selector=>document.querySelector(selector),task.field);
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
    if(field){
      probe.sameField=await field.evaluate((node,selector)=>{
        const matches=document.querySelectorAll(selector);
        return !!node && matches.length===1 && matches[0]===node;
      },observedField);
      await field.dispose();
      if(!probe.sameField) return finish();
    }
    // A baseline handler may change the field's path. A repaired run still
    // drives only the field bound on the fresh pre-activation page.
    if(await reach(repaired ? task.field : observation.task?.field ?? task.field)){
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

async function prepareAttempt(lease,{kind,rows,hints}){
  const isGeneric=kind==='generic';
  let baselinePage,baseline,grounds,taskKey,gap;
  const details=()=>({kind,grounded:[],stage:'baseline',baseline,taskKey,gap});
  const unsupported=reason=>empty('unsupported',{...details(),reason});
  const collectBaseline=async()=>{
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
    let staticOnly=isGeneric, target=rows[0].target, nameGrounded=true;
    if(isGeneric){
      if(initial.reason) return unsupported(initial.reason);
      if(!initial.nodes.some(node=>node.selector===rows[0].target)) return unsupported('GENERIC_TARGET_UNGROUNDED');
      grounds={...initial,...collectArgs};
      baseline=await genericRun(baselinePage,grounds);
      if(!baseline.probes.every(probe=>probe.generic?.trusted===true)) return unsupported('GENERIC_BASELINE_NOT_REPRODUCED');
    } else {
      if(!task || kind!=='form' && task.container!==target)
        return unsupported(initial.reason??(kind==='form'?'FORM_TASK_UNGROUNDED':'MODAL_TASK_UNGROUNDED'));
      if(kind==='form'){
        target=task.field;
        nameGrounded=initial.nodes.some(node=>node.purposes?.includes('label')&&(node.text||node.name));
        if(!nameGrounded&&rows.every(row=>row.check==='field-name')) return unsupported('FORM_NAME_SOURCE_UNGROUNDED');
      }
      gap=kind==='form'&&formGap(task);
      if(!gap){
        const observedField=kind==='form'&&hints.findings.some(row=>row.check!=='field-name'&&row.observed?.field===rows[0].target)
          ? rows[0].target : null;
        baseline=await keyboardRun(baselinePage,kind,task,hints,false,observedField);
        if(observedField && !(baseline.probe.sameField && baseline.observation?.task?.field===observedField))
          return unsupported('form-finding-target-invalid');
        if(kind==='form'&&!(baseline.probe.started&&baseline.probe.errorVisible)) gap='FORM_INVALID_ERROR_NOT_REPRODUCED';
        if(kind==='dialog'&&!baseline.probe.opened) return unsupported('MODAL_KEYBOARD_OPEN_NOT_REPRODUCED');
        if(kind==='dialog'&&baseline.observation?.reason==='dialog-modal-not-established')
          return unsupported('dialog-modal-not-established');
        const caption=kind==='dialog'&&initial.nodes.find(node=>node.purposes?.includes('dialog-caption'));
        if(caption && (baseline.observation?.task?.title!==task.title ||
          !baseline.observation.nodes.some(node=>node.selector===caption.selector&&node.text===caption.text)))
          return unsupported('dialog-title-not-reproduced');
      }
      if(gap){
        if(!rows.some(row=>row.check==='field-name')) return unsupported(gap);
        if(!nameGrounded) return unsupported('FORM_NAME_SOURCE_UNGROUNDED');
        if(target!==rows[0].target) return unsupported('FORM_NAME_BASELINE_NOT_REPRODUCED');
        staticOnly=true;
        baseline=await staticRun(baselinePage,kind);
        if(!baseline.audit.initial.some(row=>row.source==='collector'&&row.check==='field-name'&&row.target===task.field))
          return unsupported('FORM_NAME_BASELINE_NOT_REPRODUCED');
      }
      // Proposals operate on a fresh page, never on its post-action layout.
      const nodes=initial.nodes;
      grounds={nodes,task,hints};
      taskKey=JSON.stringify(kind==='form'?[kind,task.form,task.field,task.submit]:[kind,task.container,task.opener]);
    }
    const nodes=new Map();
    for(const node of grounds.nodes) nodes.set(node.selector,{...nodes.get(node.selector),...node});
    const selectors=new Set(nodes.keys());
    const findings=uniquePairs((isGeneric?rows:staticOnly?rows.filter(row=>row.check==='field-name'):
      [...hints.findings,...initial.findings,...(baseline.observation?.findings??[]),...rows])
      .filter(row=>(row.target===target||row.target===rows[0].target)&&selectors.has(target)&&
        (row.check!=='field-name'||nameGrounded)).map(row=>({check:row.check,target})));
    if(!findings.length) return unsupported('REPAIR_FINDING_TARGET_UNGROUNDED');
    const grounded=rows.filter(row=>findings.some(finding=>row.check===finding.check)).map(pair);
    if(!grounded.length) return unsupported('REPAIR_FINDING_TARGET_UNGROUNDED');
    // Raw observations and form samples are used only inside the local lease.
    const request={kind:kind==='dialog'?'modal':kind,evidence:{nodes:[...nodes.values()],findings},
      task:kind==='form'?{...task,valid:null,invalid:null}:task};
    return {request,grounded,grounds,baseline,task,taskKey,gap,staticOnly,hints,kind,target,nameGrounded};
  };
  let result;
  try { result=await collectBaseline(); }
  catch(error) {
    const reason=errorCode(error)??'REPAIR_BROWSER_ERROR';
    result=empty('unavailable',{...details(),error:reason,reason});
  }
  try { await baselinePage?.close(); }
  catch {
    const reason='REPAIR_CLEANUP_FAILED';
    return empty('unavailable',{...details(),reason,error:reason});
  }
  return result;
}

const errorCode=error=>/\b((?:MODEL|REPAIR|BOUNDED|GENERIC_REPAIR)_[A-Z0-9_]+)\b/.exec(error?.message)?.[1];

async function verifyAttempt(lease,prepared,provider,feedback){
  const {kind,grounded,grounds,baseline,task,taskKey,gap,staticOnly,hints,request,target,nameGrounded}=prepared;
  const isGeneric=kind==='generic',providerResponses=[];
  let repairedPage,proposal,diff,repaired,attempted,final,finalAudit,newIssues,verificationReason;
  let stage='proposal',applied=false,rollbackCompleted=false;
  const details=()=>({kind,grounded,proofTarget:target,nameGrounded,eligible:true,stage,baseline,proposal,diff,repaired,attempted,taskKey,gap,
    newIssues,final,finalAudit,rollbackCompleted,verificationReason,providerResponses,...(feedback&&{feedback})});
  const rollback=async()=>{
    final=await call(repairedPage.page,kind,'rollback',null,grounds);
    finalAudit=await call(repairedPage.page,kind,'scan');
    rollbackCompleted=true;
  };
  const execute=async()=>{
    proposal=await provider(structuredClone(feedback?{...request,feedback}:request),receipt=>providerResponses.push(receipt));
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
    newIssues=auditChanges(baseline.audit,repaired.audit);
    const proven=new Set((attempted.verifiedPairs??[]).filter(row=>row.target===target).map(row=>row.check));
    const verifiedPairs=grounded.filter(row=>proven.has(row.check)&&(!nameOnly||row.check==='field-name'));
    const taskRecovered=!staticOnly&&attempted.taskRecovered===true;
    const passed=isGeneric ? attempted.verified===true : nameOnly ? !attempted.newIssues?.length :
      attempted.verified===true&&taskRecovered;
    if(newIssues.length||!passed||!verifiedPairs.length){
      verificationReason=newIssues.length?'REPAIR_INTRODUCED_FINDINGS':attempted.reason??(!passed?'REPAIR_PROOF_INCOMPLETE':'REPAIR_PAIR_NOT_VERIFIED');
      stage='rollback';
      await rollback();
      return empty('not-verified',{...details(),reason:verificationReason});
    }
    return {...details(),status:'verified',reason:'REPAIR_VERIFIED',verified:true,
      taskRecovered:isGeneric?'n/a':taskRecovered,verifiedPairs};
  };
  let result;
  try { result=await execute(); }
  catch(error) {
    const code=errorCode(error);
    const rejected=stage==='prepare'&&(code==='REPAIR_PROPOSAL_DENIED'||code?.startsWith('GENERIC_REPAIR_'));
    if(applied&&stage!=='rollback') await rollback().catch(()=>{});
    const reason=code??(stage==='proposal'?'MODEL_ERROR':'REPAIR_BROWSER_ERROR');
    result=empty(rejected?'rejected':'unavailable',{...details(),error:reason,reason});
  }
  try { await repairedPage?.close(); }
  catch {
    if(applied&&!rollbackCompleted&&stage!=='rollback') await rollback().catch(()=>{});
    const reason='REPAIR_CLEANUP_FAILED';
    return empty('unavailable',{...details(),stage:'cleanup',reason,error:reason,priorReason:result.reason});
  }
  return result;
}

function verificationFeedback(attempt){
  const reason=attempt.reason.replaceAll('-','_').toUpperCase();
  // The rollback voids all credit for the attempt; only its exact grounded pairs remain.
  return {reason:/^[A-Z][A-Z0-9_]{0,63}$/u.test(reason)?reason:'REPAIR_PROOF_INCOMPLETE',
    remaining:attempt.grounded.slice(0,12).map(({check})=>({check,target:attempt.proofTarget}))};
}

export async function runRepair({browser,base,fixture,external=false,raw,recheck,agent,provider}){
  const noAttempts={pairStatuses:[],attempts:[],providerResponses:[],recoveredTaskCount:0,firstVerified:0,retryVerified:0};
  if(agent?.status!=='ok') return empty('diagnostic-unavailable',{...noAttempts,reason:'DIAGNOSTIC_UNAVAILABLE'});
  const confirmed=uniquePairs((agent.confirmed??[]).map(pair));
  if(!confirmed.length) return empty('not-applicable',{...noAttempts,reason:'NO_CONFIRMED_FINDINGS'});
  const observations=[...(raw?.observations??[]),...(recheck?.observations??[])];
  const independent=uniquePairs([...(recheck?.findings??[]),...(raw?.findings??[])]);
  const byId=new Map(independent.map(row=>[id(row),row]));
  const pairStatuses=new Map(), groups=new Map(), attempts=[];
  const results=[];
  let retryUsed=false,stopDispatch=false;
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
    if(stopDispatch){
      for(const row of rows)status(row,'unavailable','REPAIR_PRIOR_CLEANUP_FAILED',{taskRecovered:false});
      return;
    }
    const findings=kind==='generic'?rows:independent.filter(row=>row.target===rows[0].target&&checks[kind].has(row.check));
    const prepared=await prepareAttempt(lease,{kind,rows,hints:{findings,observations}});
    const group=results.length;
    const record=(attempt,attemptNumber)=>attempts.push({group,attemptNumber,providerResponses:[],...attempt})-1;
    let attempt=prepared.request?await verifyAttempt(lease,prepared,provider):prepared;
    let index=record(attempt,1);
    // This gate is page-wide, and reached only after rollback, its rescan, and context close.
    if(!retryUsed&&attempt.status==='not-verified'&&attempt.rollbackCompleted){
      retryUsed=true;
      attempt=await verifyAttempt(lease,prepared,provider,verificationFeedback(attempt));
      index=record(attempt,2);
    }
    results.push(attempt);
    if(attempt.reason==='REPAIR_CLEANUP_FAILED')stopDispatch=true;
    for(const row of rows){
      const verified=attempt.verifiedPairs.some(result=>id(result)===id(row));
      const unsupported=attempt.gap&&row.check!=='field-name' ? attempt.gap :
        attempt.nameGrounded===false&&row.check==='field-name' ? 'FORM_NAME_SOURCE_UNGROUNDED' : null;
      const state=verified?'verified':unsupported?'unsupported':attempt.verified?'not-verified':attempt.status;
      const reason=verified?'REPAIR_VERIFIED':unsupported??(attempt.verified?'REPAIR_PAIR_NOT_VERIFIED':attempt.reason);
      status(row,state,reason,{attempt:index,taskRecovered:verified?attempt.taskRecovered:false});
    }
  };
  for(const {kind,rows} of groups.values()) await run(kind,rows);
  const verifiedPairs=uniquePairs(results.flatMap(attempt=>attempt.verifiedPairs));
  const countVerified=attemptNumber=>uniquePairs(attempts.filter(row=>row.attemptNumber===attemptNumber).flatMap(row=>row.verifiedPairs)).length;
  const recoveredTaskCount=new Set(results.filter(attempt=>attempt.taskRecovered===true).map(attempt=>attempt.taskKey)).size;
  const summary=results.find(attempt=>attempt.status==='unavailable')??results.find(attempt=>attempt.verified)??results[0];
  const pairs=confirmed.map(row=>pairStatuses.get(id(row)));
  const state=summary?.status==='unavailable'?'unavailable':verifiedPairs.length&&pairs.some(row=>row.status!=='verified')?'partially-verified':
    summary?.status??'unsupported';
  const reason=state==='partially-verified'?'REPAIR_PARTIAL':summary?.reason??(pairs.length===1?pairs[0].reason:'NO_ELIGIBLE_REPAIR_MAPPING');
  return {...summary,status:state,reason,attempts,pairStatuses:pairs,verifiedPairs,
    providerResponses:attempts.flatMap(attempt=>attempt.providerResponses),firstVerified:countVerified(1),retryVerified:countVerified(2),
    grounded:uniquePairs(attempts.flatMap(attempt=>attempt.grounded)),eligible:attempts.some(attempt=>attempt.eligible),
    verified:verifiedPairs.length>0,taskRecovered:recoveredTaskCount>0?true:verifiedPairs.length&&attempts.some(attempt=>attempt.verified&&attempt.taskRecovered==='n/a')?'n/a':false,recoveredTaskCount};
}
