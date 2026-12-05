export async function previewResult(evidence, fetcher=globalThis.fetch) {
  const response=await fetcher('/api/hypothesize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(evidence),signal:AbortSignal.timeout(28000)});
  const payload=await response.json();
  if(response.ok && ['LIVE_HYPOTHESES_ONLY','REPLAY'].includes(payload.mode) && Array.isArray(payload.hypotheses) && Array.isArray(payload.steps)) return {...payload,verified:false};
  if(![429,503].includes(response.status)) return {mode:'UNAVAILABLE',code:payload.code??'REQUEST_FAILED',verified:false};
  return loadRecording(payload,fetcher);
}

async function loadRecording(payload,fetcher) {
  const saved=await fetcher('/live-repair-recording.json',{cache:'no-store',signal:AbortSignal.timeout(5000)});
  if(!saved.ok) return {mode:'UNAVAILABLE',code:payload.code??'RECORDING_UNAVAILABLE',verified:false};
  const recording=await saved.json();
  const {kind,scope,newRun}=recording?.provenance??{};
  const recordedAt=recording?.recordedAt;
  if(kind!=='stored-recording'||scope!=='development-pages-only'||newRun!==false||
     typeof recordedAt!=='string'||!/^2026-12-04T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(recordedAt)||
     !Number.isFinite(Date.parse(recordedAt))||new Date(recordedAt).toISOString()!==recordedAt||
     recording.source!=='LOCAL_LIVE_SYNTHETIC'||!Array.isArray(recording.repairs)||!recording.repairs.length||
     recording.repairs.some(r=>r?.providerResponse?.status!==200||r.verified!==true||r.taskRecovered!==true)) return {mode:'UNAVAILABLE',code:'RECORDING_INVALID',verified:false};
  return {mode:'REPLAY',code:payload.code??'MODEL_UNAVAILABLE',replay:{kind,scope,newRun,recordedAt},currentFixtureVerified:false,verified:false,taskRecovered:false,recording};
}

export function replayBanner(packet) {
  if(packet.recording && packet.replay?.kind==='stored-recording') {
    return `REPLAY — ${packet.replay.recordedAt.slice(0,10)} stored recording from development pages only; not a new run. Nothing was verified or applied on the current fixture.`;
  }
  return 'REPLAY — saved results, not a new run. Nothing was verified or applied on the current fixture.';
}

export const supportsLiveRepair=kind=>kind==='form'||kind==='modal';
const pair=({check,target})=>JSON.stringify([check,target]);
const encoder=new TextEncoder();
const showDiff=diff=>typeof diff==='string'?diff:JSON.stringify(diff,null,2);
const baselineGuide={
  form:'Baseline: leave the field empty, tab to the submit button, then press Enter.',
  modal:'Baseline: press Enter on the dialog opener.',
};
const restartModal='Press Escape to close the baseline dialog before retesting.';


export async function requestProposal(input,signal,fetcher=globalThis.fetch) {
  const body=JSON.stringify(input);
  if(!input.evidence || typeof input.evidence!=='object' || encoder.encode(body).length>8000) throw new Error('BOUNDED_REPAIR_EVIDENCE_REQUIRED');
  const response=await fetcher('/api/repair',{
    method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body,
    signal:AbortSignal.any([signal,AbortSignal.timeout(28000)]),
  });
  const packet=await response.json();
  if(response.status===429 && packet?.code==='MODEL_BUDGET_EXHAUSTED') return loadRecording(packet,fetcher);
  if(!response.ok || packet?.mode!=='LIVE_REPAIR_PROPOSAL' || !packet.budget || typeof packet.budget!=='object' ||
     !packet.proposal || Object.keys(packet.proposal).join()!=='operations' || !Array.isArray(packet.proposal.operations)) {
    throw Object.assign(new Error('REPAIR_PROPOSAL_UNAVAILABLE'),{
      code:typeof packet?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(packet.code)?packet.code:'REPAIR_PROPOSAL_UNAVAILABLE',
      budget:Array.isArray(packet?.budget)?packet.budget.slice(0,1):[],
    });
  }
  return {proposal:packet.proposal,budget:packet.budget};
}

export function attachLiveFlow({iframe,status,results,live,sync}) {
  const ui=id=>document.getElementById(id);
  const panel=ui('live-flow'), instructions=ui('live-instructions'), baseline=ui('start-baseline'),
    review=ui('proposal-review'), heading=ui('repair-diff-heading'), diff=ui('repair-diff'), proposal=ui('repair-proposal'),
    apply=ui('apply-proposal'), retest=ui('start-repaired'), retry=ui('retry-live'), reset=ui('reset-live'),
    history=ui('repair-history'), attempts=ui('repair-attempts');
  let session=null;
  const isCurrent=s=>session===s && !s.abort.signal.aborted;
  const selected=s=>isCurrent(s) && s.doc && s.doc===iframe.contentDocument;
  const attempt=s=>s.result.attempts.at(-1);
  const updateAttempt=(s,fields)=>Object.assign(attempt(s),fields);
  function phase(s,name,message,focus) {
    if(!isCurrent(s))return;
    s.phase=name;
    panel.hidden=false;
    baseline.hidden=name!=='baseline-ready';
    apply.hidden=name!=='review';
    retest.hidden=name!=='retest-ready';
    retry.hidden=name!=='retry-ready';
    review.hidden=!(name==='review'||name==='retest-ready'||name==='retest');
    instructions.textContent=message;
    status.textContent=message;
    focus?.focus();
  }
  function display(s) {
    if(!isCurrent(s))return;
    results.textContent=JSON.stringify(s.result,null,2);
    history.hidden=!s.result.attempts.length;
    const sections=s.result.attempts.map(row=>{
      const section=document.createElement('div');
      const append=(tag,text)=>{
        const el=document.createElement(tag);
        el.textContent=text;
        if(tag==='pre')el.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere';
        section.append(el);
      };
      append('h4',`Attempt ${row.number}`);
      append('p',row.status);
      if(row.failure) {
        append('p',`Reason: ${row.failure.reason}`);
        append('p',`Remaining check and target pairs: ${row.failure.remaining.map(({check,target})=>`${check} on ${target}`).join('; ') || 'none'}`);
      }
      if(row.rollback!=='not applied')append('p',`Rollback: ${row.rollback}`);
      // The active review already presents these without duplicating them in history.
      if(row.proposal && (row.failure || row.verified)) {
        append('p','Proposed operations');
        append('pre',showDiff(row.proposal));
      }
      if(row.diff && (row.failure || row.verified)) {
        append('p','DOM diff');
        append('pre',row.diff);
      }
      return section;
    });
    attempts.replaceChildren(...sections);
  }
  function clear() {
    const s=session;
    session=null;
    if(s) {
      s.abort.abort();
      s.stop?.();
      try {s.edit?.rollback();} catch { /* navigation replaces the fixture */ }
    }
    panel.hidden=true;
    diff.textContent='';
    proposal.textContent='';
    attempts.replaceChildren();
    history.hidden=true;
    instructions.textContent='';
  }
  function reload(s) {
    const previous=iframe.contentDocument;
    s.doc=null;
    return new Promise((resolve,reject)=>{
      const signal=AbortSignal.any([s.abort.signal,AbortSignal.timeout(10000)]);
      iframe.addEventListener('load',()=>{
        const doc=iframe.contentDocument;
        if(doc!==previous && doc?.URL===s.fixture && doc.querySelector('main'))resolve(doc);
        else reject(new Error('FIXTURE_UNAVAILABLE'));
      },{once:true,signal});
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      iframe.src=s.fixture;
    });
  }
  function fail(s,message,reason='FIXTURE_UNAVAILABLE') {
    if(!isCurrent(s))return;
    s.stop?.();
    s.result={...s.result,verified:false,taskRecovered:false};
    if(s.applied) {
      void restore(s,message,reason,null,false);
      return;
    }
    if(attempt(s) && !attempt(s).failure && !attempt(s).verified) {
      updateAttempt(s,{status:'Stopped. No edit was applied.',failure:{reason,remaining:s.result.confirmedFindings}});
    }
    display(s);
    phase(s,'failed',message,reset);
  }
  async function restore(s,message,reason,proof,canRetry=true) {
    if(!isCurrent(s) || !s.applied)return;
    s.stop?.();
    const verifiedPairs=new Set((proof?.verifiedPairs??[]).map(pair));
    const remaining=s.result.confirmedFindings.filter(f=>!verifiedPairs.has(pair(f)));
    updateAttempt(s,{status:message,failure:{reason,remaining},verified:false,rollback:'restoring'});
    s.result={...s.result,mode:'LIVE_REPAIR_NOT_VERIFIED',verified:false,taskRecovered:false};
    let rolledBack=selected(s);
    try {s.edit.rollback();} catch {rolledBack=false;}
    s.applied=false;
    s.edit=null;
    display(s);
    phase(s,'restoring',`${message} Restoring the original fixture.`,reset);
    try {
      const doc=await reload(s);
      if(!isCurrent(s))return;
      s.doc=doc;
    } catch {rolledBack=false;}
    if(!isCurrent(s))return;
    updateAttempt(s,{rollback:rolledBack?'restored':'not confirmed'});
    display(s);
    if(!rolledBack)return phase(s,'failed',`${message} Rollback could not be confirmed. No retry is available.`,reset);
    if(canRetry && attempt(s).number===1) {
      return phase(s,'retry-ready',`${message} The original fixture was restored. Retry once to repeat the keyboard baseline, or reset.`,retry);
    }
    phase(s,'failed',`${message} The original fixture was restored. No further retry is available.`,reset);
  }
  const makeSession=kind=>({kind,fixture:iframe.src,abort:new AbortController(),result:{mode:'LIVE_KEYBOARD_REPAIR',attempts:[],verified:false,taskRecovered:false}});
  async function start(kind) {
    if(session || !supportsLiveRepair(kind))return;
    const s=session=makeSession(kind);
    sync(); results.textContent='';
    phase(s,'loading','Loading a fresh fixture for the live keyboard check.',reset);
    try {
      const [doc,helper,collector]=await Promise.all([reload(s),import('./repair.js'),import('./collector.js')]);
      if(!isCurrent(s))return;
      s.doc=doc; s.helper=helper; s.collector=collector;
      s.task=helper.collectRepair(doc,kind).task;
      if(!s.task)return fail(s,'No unambiguous keyboard task was found.');
      s.initial=(await collector.snapshotFixture(doc)).elements;
      if(!selected(s))return;
      phase(s,'baseline-ready',baselineGuide[kind],baseline);
    } catch {fail(s,'Live keyboard repair unavailable. Reset to try again.');}
  }
  function listen(s,onKey) {
    s.stop?.();
    const controller=new AbortController();
    // Observe before the repair's document-capture default-action guard.
    s.doc.defaultView.addEventListener('keydown',event=>{
      if(selected(s) && event.isTrusted && !event.repeat && !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey)onKey(event);
    },{capture:true,signal:controller.signal});
    s.keySignal=controller.signal;
    s.stop=()=>{controller.abort(); s.probe?.abort();};
  }
  const later=(s,callback)=>setTimeout(()=>{if(selected(s))callback();},0);
  function afterKey(s,keyDown,callback) {
    const win=s.doc.defaultView;
    const sequence=keyDown.code||keyDown.key;
    const released=event=>{
      if(!event.isTrusted || (event.code||event.key)!==sequence)return;
      win.removeEventListener('keyup',released,true);
      later(s,callback);
    };
    win.addEventListener('keyup',released,{capture:true,signal:s.keySignal});
  }
  const node=(s,selector)=>selector?s.doc.querySelector(selector):null;
  const visible=el=>!!el?.checkVisibility({visibilityProperty:true});
  const activate=(s,event,selector)=>event.target===node(s,selector) && event.key==='Enter' && !event.shiftKey;

  function runBaseline(s,isRetry=false) {
    const form=s.kind==='form', trigger=form?s.task.submit:s.task.opener;
    const entry=node(s,form?s.task.field:trigger);
    if(!entry)return fail(s,'Baseline keyboard target unavailable. Reset and try again.');
    phase(s,'baseline',isRetry?baselineGuide[s.kind].replace('Baseline:','Retry baseline:'):baselineGuide[s.kind]);
    listen(s,event=>{
      if(s.probe || !activate(s,event,trigger))return;
      try {
        s.probe=s.collector.beginProbe(s.doc,trigger);
        later(s,()=>{
          try {
            const probe=s.probe.end();
            s.stop();
            void analyze(s,trigger,probe,isRetry);
          } catch {fail(s,'Baseline evidence could not be collected. Reset and try again.');}
        });
      } catch {fail(s,'Baseline evidence could not be collected. Reset and try again.');}
    });
    entry.focus();
  }
  baseline.addEventListener('click',()=>{
    const s=session;
    if(s?.phase==='baseline-ready' && selected(s))runBaseline(s);
  });

  retry.addEventListener('click',()=>{
    const s=session;
    if(s?.phase!=='retry-ready' || !selected(s) || s.result.attempts.length!==1 || attempt(s).rollback!=='restored')return;
    s.result.attempts.push({number:2,status:'Repeating the keyboard baseline on the original fixture.',verified:false,rollback:'not applied'});
    delete s.result.proposal;
    delete s.result.budget;
    display(s);
    s.probe=null;
    runBaseline(s,true);
  });

  async function analyze(s,trigger,probe,isRetry) {
    const form=s.kind==='form';
    try {
      const effect=node(s,form?s.task.error:s.task.container);
      if((effect&&!visible(effect)) || (!form&&!effect) || (form && node(s,s.task.field)?.validity.valid)) {
        return fail(s,'Baseline issue was not reproduced. No repair was requested.','BASELINE_NOT_REPRODUCED');
      }
      const observed=s.helper.collectRepair(s.doc,s.kind);
      if(!isRetry) {
        const dialog=probe.dialog ?? (probe.openedDialog && s.collector.getDialogState(s.doc,probe.openedDialog));
        const observation={target:trigger,action:'Enter',formMode:form?'invalid':null,evidence:probe.evidence,dialog};
        const modelEvidence={initial:s.initial,observations:[observation]};
        if(encoder.encode(JSON.stringify(modelEvidence)).length>48000)throw new Error('EVIDENCE_TOO_LARGE');
        phase(s,'hypotheses','Requesting live hypotheses from fresh keyboard evidence.',reset);
        const packet=await previewResult(modelEvidence,(url,options)=>fetch(url,{
          ...options,...(url==='/api/hypothesize' && {headers:{...options.headers,'X-FixProof-Guided':'1'}}),
          signal:AbortSignal.any([s.abort.signal,options.signal]),
        }));
        if(!selected(s))return;
        if(packet.mode==='REPLAY')return showReplay(s,packet);
        if(packet.mode!=='LIVE_HYPOTHESES_ONLY')return fail(s,'Live hypotheses unavailable. No repair was requested.');
        s.result={...s.result,mode:packet.mode,hypotheses:packet.hypotheses,confirmedFindings:[]};
      }
      phase(s,'recheck','Independently rechecking live hypotheses against this fixture.');
      // The helper reads the current DOM again, independently of the model reply.
      const local=s.helper.collectRepair(s.doc,s.kind);
      const observedPairs=new Set([...observed.findings,...probe.findings].map(pair));
      const proposedPairs=new Set(s.result.hypotheses.filter(h=>typeof h?.check==='string' && typeof h.target==='string').map(pair));
      const confirmed=local.findings.filter(f=>observedPairs.has(pair(f)) && proposedPairs.has(pair(f)))
        .map(({check,target})=>({check,target}));
      if(!isRetry)s.result.confirmedFindings=confirmed;
      if(!confirmed.length || !local.task) {
        return fail(s,'No live hypothesis matched a fresh repairable check and target. No repair was requested.','EVIDENCE_NOT_CONFIRMED');
      }
      const task=form?{...local.task,valid:null,invalid:null}:local.task;
      const input={kind:s.kind,evidence:{nodes:local.nodes,findings:confirmed},task};
      const serialized=JSON.stringify(input);
      if(isRetry && serialized!==s.originalInput) {
        return fail(s,'The retry evidence or target changed. No repair was requested.','RETRY_EVIDENCE_CHANGED');
      }
      if(!isRetry) {
        s.originalInput=serialized;
        s.result.attempts.push({number:1,verified:false,rollback:'not applied'});
      }
      if(isRetry) {
        const {reason,remaining}=s.result.attempts[0].failure;
        // Send only verifier codes and admitted pairs, never retest input or raw observations.
        input.feedback={reason,remaining:remaining.slice(0,12)};
      }
      await propose(s,local,input);
    } catch(error) {
      if(selected(s)&&attempt(s)&&error?.budget?.length)updateAttempt(s,{budget:error.budget});
      fail(s,'Live repair proposal unavailable. No edit was applied.',error?.code??'REPAIR_PROPOSAL_UNAVAILABLE');
    }
  }

  function showReplay(s,packet) {
    if(attempt(s))updateAttempt(s,{status:'Quota reached; no edit was applied.',failure:{reason:'MODEL_BUDGET_EXHAUSTED',remaining:s.result.confirmedFindings}});
    s.result={...s.result,mode:'REPLAY',recorded:packet,currentFixtureVerified:false,verified:false,taskRecovered:false};
    display(s);
    phase(s,'replay',replayBanner(packet),reset);
  }

  async function propose(s,local,input) {
    const {number}=attempt(s);
    updateAttempt(s,{status:'Requesting a repair proposal.'});
    display(s);
    phase(s,'request',`Requesting a bounded live repair proposal for attempt ${number}.`,reset);
    const response=await requestProposal(input,s.abort.signal);
    if(!selected(s))return;
    if(response.mode==='REPLAY')return showReplay(s,response);
    if(response.mode==='UNAVAILABLE')return fail(s,'Repair quota reached and replay unavailable. No edit was applied.','MODEL_BUDGET_EXHAUSTED');
    updateAttempt(s,response);
    if(!response.proposal.operations.length)return fail(s,'The model declined to propose a repair. No edit was applied.','REPAIR_DECLINED');
    s.grounds=local;
    s.edit=s.helper.prepareRepair(s.doc,s.kind,response.proposal,local);
    heading.textContent=`Attempt ${number}: proposed changes`;
    diff.textContent=showDiff(s.edit.diff);
    proposal.textContent=showDiff(response.proposal);
    updateAttempt(s,{status:'Awaiting approval. No edit has been applied.',diff:diff.textContent});
    s.result={...s.result,mode:'LIVE_REPAIR_PROPOSAL',...response};
    display(s);
    phase(s,'review',`Review the repair diff for attempt ${number}. No edit has been applied.`,heading);
  }

  apply.addEventListener('click',()=>{
    const s=session;
    if(!s || s.phase!=='review' || !selected(s))return;
    try {
      const current=s.helper.collectRepair(s.doc,s.kind);
      const stillPresent=new Set(current.findings.map(pair));
      const currentEdit=s.helper.prepareRepair(s.doc,s.kind,attempt(s).proposal,s.grounds);
      if(!s.result.confirmedFindings.every(f=>stillPresent.has(pair(f))) ||
         showDiff(currentEdit.diff)!==attempt(s).diff)return fail(s,'The fixture changed after review. No edit was applied; reset to try again.','REPAIR_EVIDENCE_CHANGED');
      // Keep the reviewed edit: its apply() also checks original DOM node identity.
      s.applied=true;
      s.edit.apply();
      updateAttempt(s,{status:'Applied, not yet verified.',rollback:'not needed yet'});
      display(s);
      phase(s,'retest-ready',s.kind==='form'?'Repair applied, not yet verified. Start with an invalid value.':`Repair applied, not yet verified. ${restartModal}`,retest);
    } catch {fail(s,'The repair could not be applied. Reset to try again.','REPAIR_APPLY_FAILED');}
  });

  function rejectVerification(s,reason,message,proof) {
    if(proof===undefined) {
      try {proof=s.helper.checkRepair(s.doc,s.kind);} catch {proof=null;}
    }
    void restore(s,message,reason,proof);
  }
  function verify(s) {
    try {
      const proof=s.helper.checkRepair(s.doc,s.kind);
      const verifiedPairs=new Set((proof.verifiedPairs??[]).map(pair));
      if(proof.verified!==true || proof.taskRecovered!==true || !s.result.confirmedFindings.every(f=>verifiedPairs.has(pair(f)))) {
        return rejectVerification(s,'KEYBOARD_TASK_NOT_RECOVERED','The keyboard check did not recover the task. The repair was discarded.',proof);
      }
      s.stop();
      updateAttempt(s,{status:'Verified: keyboard task recovered.',verified:true,rollback:'not required'});
      s.result={...s.result,mode:'LIVE_REPAIR_VERIFIED',proof,verified:true,taskRecovered:true};
      display(s);
      phase(s,'verified','Verified in this fixture: keyboard task recovered.');
    } catch {rejectVerification(s,'KEYBOARD_CHECK_INCOMPLETE','The keyboard check could not finish. The repair was discarded.',null);}
  }

  function retestModal(s) {
    const {container,opener,first:firstSelector,last,close}=s.task;
    const dialog=node(s,container),first=node(s,firstSelector);
    if(!visible(dialog) || !first)return rejectVerification(s,'DIALOG_TARGET_UNAVAILABLE','The open dialog is unavailable. The repair was discarded.');
    phase(s,'retest',restartModal);
    first.focus();
    const modalSteps=[
      {key:'Escape',within:true,focus:opener,hidden:true,next:'Now press Enter to open the dialog.'},
      {key:'Enter',target:opener,focus:firstSelector,hidden:false,next:'Press Shift+Tab to check the backward wrap.'},
      {key:'Tab',shift:true,target:firstSelector,focus:last,hidden:false,next:'Press Tab to check the forward wrap.'},
      {key:'Tab',target:last,focus:firstSelector,hidden:false,next:'Now close the dialog: press Escape or tab to its close button and press Enter.'},
      {close:true,focus:opener,hidden:true},
    ];
    let index=0, pending=false;
    listen(s,event=>{
      if(pending || s.phase!=='retest')return;
      const step=modalSteps[index];
      const closure=dialog.contains(event.target)&&(event.key==='Escape'||activate(s,event,close));
      const matches=step.close?closure:event.key===step.key && event.shiftKey===!!step.shift && (step.within?dialog.contains(event.target):event.target===node(s,step.target));
      const closesEarly=index>0 && closure;
      if(!matches && !closesEarly)return;
      pending=true;
      afterKey(s,event,()=>{
        pending=false;
        if(!matches || visible(dialog)===step.hidden || s.doc.activeElement!==node(s,step.focus)) {
          return rejectVerification(s,'DIALOG_FOCUS_SEQUENCE_FAILED','The dialog did not complete the guided focus sequence. The repair was discarded.');
        }
        index++;
        if(step.next)phase(s,'retest',step.next);
        else verify(s);
      });
    });
  }

  retest.addEventListener('click',()=>{
    const s=session;
    if(!s || s.phase!=='retest-ready' || !selected(s))return;
    if(s.kind==='modal')return retestModal(s);
    const entry=node(s,s.task.field);
    if(!entry)return rejectVerification(s,'FORM_TARGET_UNAVAILABLE','Keyboard target unavailable. The repair was discarded.');
    phase(s,'retest',`Repaired form: ${s.task.invalid?'enter the invalid sample '+s.task.invalid:'leave the field empty'}, tab to submit, then press Enter.`);
    entry.focus();
    let invalidSeen=false, pending=false;
    listen(s,event=>{
      if(pending || s.phase!=='retest' || !activate(s,event,s.task.submit))return;
      pending=true;
      afterKey(s,event,()=>{
        pending=false;
        try {
          if(!invalidSeen) {
            if(entry.validity.valid || s.doc.activeElement!==entry || entry.getAttribute('aria-invalid')!=='true') {
              const reason=entry.validity.valid?'FORM_INVALID_STEP_NOT_OBSERVED':s.doc.activeElement!==entry?'FORM_FOCUS_NOT_RESTORED':'FORM_INVALID_STATE_MISSING';
              return rejectVerification(s,reason,'The invalid submission did not return to the field as expected. The repair was discarded.');
            }
            invalidSeen=true;
            return phase(s,'retest',`Now correct the address or field with the valid sample ${s.task.valid}, tab to submit, then press Enter.`);
          }
          if(!entry.validity.valid)return;
          verify(s);
        } catch {rejectVerification(s,'KEYBOARD_CHECK_INCOMPLETE','The keyboard check could not finish. The repair was discarded.',null);}
      });
    });
  });

  reset.addEventListener('click',async()=>{
    if(!session || session.phase==='resetting')return;
    const kind=session.kind;
    clear();
    const s=session=makeSession(kind);
    results.textContent='';
    phase(s,'resetting','Resetting the fixture.',reset);
    try {
      await reload(s);
      if(!isCurrent(s))return;
      clear(); sync();
      status.textContent='Fixture ready.';
      live.focus();
    } catch {fail(s,'Fixture reset failed. Load the fixture again.');}
  });
  return {get active(){return !!session;},start,clear,onLoad(doc){
    if(session?.doc && session.doc!==doc)fail(session,'Fixture changed. Reset to start a new keyboard check.');
  }};
}
