import { mkdir, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openRepairFixture } from './local.mjs';

const checks={form:new Set(['field-name','error-focus','error-description','invalid-state']),
  dialog:new Set(['dialog-name','dialog-entry','dialog-trap','dialog-return'])};
const id=({check,target})=>JSON.stringify([check,target]);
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

export async function mockDevelopmentRepairProvider({kind,evidence:{task,nodes,findings}}){
  const operations=[];
  const add=(op,target,related=null,value=null)=>operations.push({op,target,related,value});
  const has=check=>findings.some(row=>row.check===check);
  if(kind==='form'){
    const label=nodes.find(node=>node.purposes?.includes('label'))?.selector;
    if(label && has('field-name')) add('linkLabel',task.field,label);
    if(has('invalid-state')||has('error-description')) add('markInvalidAndDescribe',task.field,task.error);
    if(has('error-focus')) add('focusFirstInvalidOnSubmit',task.form);
  } else if(kind==='dialog') add('dialogize',task.container,task.opener,task.title);
  return {operations};
}

export function creditDevelopmentRepair(agent,repair){
  if(!(repair.verified&&repair.taskRecovered)) return [];
  const verified=new Set(repair.verifiedPairs.map(id));
  const grounded=new Set(repair.grounded.map(id));
  const credited=[];
  for(const row of agent.confirmed) if(verified.has(id(row))&&grounded.has(id(row))){
    row.verified=row.taskRecovered=true;
    credited.push({check:row.check,target:row.target});
  }
  return credited;
}

async function call(page,kind,action,proposal,grounds){
  let timer;
  const evaluation=page.evaluate(async ({kind,action,proposal,grounds})=>{
    const {collectRepair,prepareRepair,checkRepair}=await import('/dev-repair.js');
    const doc=document.querySelector('iframe').contentDocument;
    if(action==='collect') return collectRepair(doc,kind);
    if(action==='prepare'){
      window.repairEdit=prepareRepair(doc,kind,proposal,grounds);
      return window.repairEdit.diff;
    }
    if(action==='apply') return window.repairEdit.apply();
    if(action==='rollback'){ window.repairEdit.rollback(); return collectRepair(doc,kind); }
    if(action==='check') return checkRepair(doc,kind);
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

async function keyboardRun({page,frame},kind,task,repaired=false){
  const scan=()=>call(page,kind,'scan');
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
    return {audit,probe,observation:observation??await call(page,kind,'collect')};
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
    observation=await call(page,kind,'collect');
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
  observation=await call(page,kind,'collect');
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

function matching(rows,kind,task){
  const target=kind==='form' ? task.field : task.container;
  return [...new Map((rows??[]).filter(row=>row.target===target&&checks[kind].has(row.check))
    .map(({check,target})=>[id({check,target}),{check,target}])).values()];
}

function auditChanges(before,after){
  return Object.keys(before).flatMap(state=>{
    const old=new Set(before[state].map(row=>JSON.stringify(row)));
    return after[state].filter(row=>!old.has(JSON.stringify(row))).map(row=>({state,...row}));
  });
}

export async function runDevelopmentRepair({browser,base,fixture,external=false,raw,agent,provider}){
  if(agent?.status!=='ok') return empty('diagnostic-unavailable');
  const independent=raw?.findings??[];
  const kinds=Object.keys(checks).filter(kind=>independent.some(({check})=>checks[kind].has(check)));
  if(!kinds.length) return empty('unsupported');
  const lease={browser,base,fixture,external};
  let baselinePage,repairedPage,baseline,proposal,diff,repaired,attempted,grounded,kind,eligible=false,stage='baseline';
  let applied=false;
  try {
    baselinePage=await openRepairFixture(lease);
    const candidates=[];
    const observed=new Set(independent.map(id));
    for(const candidate of kinds){
      const initial=await call(baselinePage.page,candidate,'collect');
      if(!initial.task||!matching(independent,candidate,initial.task).length) continue;
      eligible=true;
      const matches=matching(agent.confirmed,candidate,initial.task).filter(row=>observed.has(id(row)));
      if(matches.length) candidates.push({initial,kind:candidate,grounded:matches});
    }
    if(!candidates.length) return empty(eligible ? 'no-grounded-finding' : 'unsupported',{eligible});
    if(candidates.length>1) return empty('ambiguous-task',{eligible});
    const {initial,kind:selected,grounded:confirmed}=candidates[0];
    const {task}=initial;
    kind=selected;
    grounded=confirmed;
    if(kind==='form'&&(!task.error||typeof task.valid!=='string'||typeof task.invalid!=='string'))
      return empty('fixture-not-repairable',{eligible,kind,grounded});
    baseline=await keyboardRun(baselinePage,kind,task);
    await baselinePage.close();
    baselinePage=undefined;
    if(!(kind==='form' ? baseline.probe.started && baseline.probe.errorVisible : baseline.probe.opened)) return empty('fixture-not-repairable',{eligible,kind,grounded,baseline});
    const {observation}=baseline;
    const findings=[...new Map([...initial.findings,...observation.findings,...grounded].map(({check,target})=>[id({check,target}),{check,target}])).values()];
    stage='proposal';
    // The model needs control relationships, not the driver's form samples.
    const evidence={nodes:observation.nodes.length ? observation.nodes : initial.nodes,findings,
      task:kind==='form' ? {...task,valid:null,invalid:null} : task};
    proposal=await provider({kind,evidence});
    if(!proposal||!Array.isArray(proposal.operations)) return empty('unavailable',{error:'MODEL_SCHEMA',stage,eligible,kind,grounded,baseline});
    if(!proposal.operations.length) return empty('abstained',{eligible,kind,grounded,baseline,proposal});
    stage='prepare';
    repairedPage=await openRepairFixture(lease);
    diff=await call(repairedPage.page,kind,'prepare',proposal,evidence);
    stage='apply';
    await call(repairedPage.page,kind,'apply');
    applied=true;
    stage='retest';
    repaired=await keyboardRun(repairedPage,kind,task,true);
    attempted=await call(repairedPage.page,kind,'check');
    const newIssues=auditChanges(baseline.audit,repaired.audit);
    const details={eligible,kind,grounded,proposal,diff,baseline,repaired,attempted,newIssues};
    if(newIssues.length||!attempted.verified||!attempted.taskRecovered){
      stage='rollback';
      const final=await call(repairedPage.page,kind,'rollback');
      const finalAudit=await call(repairedPage.page,kind,'scan');
      return empty('not-verified',{...details,final,finalAudit});
    }
    return {...details,status:'verified',verified:true,taskRecovered:true,verifiedPairs:attempted.verifiedPairs};
  } catch(error) {
    const code=/\b((?:MODEL|REPAIR|BOUNDED)_[A-Z_]+)\b/.exec(error?.message)?.[1];
    const rejected=stage==='prepare'&&code==='REPAIR_PROPOSAL_DENIED';
    const final=applied&&stage!=='rollback' ? await call(repairedPage.page,kind,'rollback').catch(()=>undefined) : undefined;
    return empty(rejected?'rejected':'unavailable',{error:code??(stage==='proposal'?'MODEL_ERROR':'REPAIR_BROWSER_ERROR'),
      stage,eligible,kind,grounded,baseline,proposal,diff,repaired,attempted,final});
  } finally { await Promise.all([baselinePage?.close(),repairedPage?.close()]); }
}
