import { assetExtension, externalPrefix, safeAssetPath, safeFixturePath, shellPath } from './local.mjs';

const timeout=3000;
const evaluationTimeout=6000;
const settleMs=120;
const probeLimit=24;
const formTargetLimit=8;
const defaultPrefix='/fixtures/';
const collectors=new Set(['/collector.js','/dom-accessibility.js','/axe.min.js']);
const assetKinds=new Set(['script','stylesheet','image','font']);

// Runs inside the fresh sandboxed fixture. Never return values, patterns, or field names.
function prepareForm({target,mode}) {
  const action=document.querySelector(target);
  const form=action?.form ?? action?.closest('form');
  if (!form || action.type==='reset' || !action.matches('button,input:is([type="submit" i],[type="image" i],[type="button" i]),[role~="button"]')) return null;
  if (form.elements.length>24) return {status:'skipped',reason:'field-limit',fields:[]};
  const controls=[...form.elements];
  const avoided=node=>['password','file'].includes(node.type) || (node.type!=='hidden' &&
    /(?:^|\s)(?:username|current-password|new-password|one-time-code|webauthn|cc-)/i.test(node.getAttribute('autocomplete') ?? ''));
  const constraintsOf=node=>[
    ...(node.required ? ['valueMissing'] : []),
    ...(node.localName==='input' && /^(?:text|search|tel|url|email|password)$/.test(node.type) && node.hasAttribute('pattern') ? ['patternMismatch'] : []),
    ...(node.localName==='input' && ['email','url'].includes(node.type) ? ['typeMismatch'] : []),
  ];
  const fields=controls.map((node,index)=>({node,index,constraints:constraintsOf(node)}))
    .filter(({node,constraints})=>node.willValidate && constraints.length);
  if (!fields.length) return null;
  const shape=({node,index,constraints})=>({index,type:node.type,constraints});
  const flagsOf=(node,constraints)=>constraints.filter(flag=>node.validity[flag]);
  const sensitive=controls.some(avoided);
  if (mode==='blank') {
    const blank=fields.every(({node})=>!avoided(node) && (['checkbox','radio'].includes(node.type) ? !node.checked : !node.value));
    return {status:'probed',mode:blank?'blank':'initial',sensitive,fields:fields.map(field=>({...shape(field),violations:flagsOf(field.node,field.constraints)}))};
  }
  if (sensitive) return {status:'skipped',reason:'sensitive-or-file-control',fields:fields.map(shape)};

  // Small regular subset: single ASCII classes, common escapes, separators,
  // and short repeats. Never copy arbitrary literal strings from fixture patterns.
  function fromPattern(pattern) {
    if (!pattern || pattern.length>96) return null;
    let rest=pattern.replace(/^\^|\$$/g,''), sample='';
    while (rest) {
      const token=/^(\[[A-Za-z0-9-]+\]|\\[dws.-]|[-_./:])(?:\{(\d{1,2})(?:,\d{0,2})?\}|([+*?]))?/.exec(rest);
      if (!token) return null;
      const [,atom,count,repeat]=token;
      let char=({'\\d':'0','\\w':'a','\\s':' ','\\.':'.','\\-':'-'})[atom] ?? atom;
      if (atom.startsWith('[')) {
        try {
          const matches=new RegExp(atom,'v');
          char=[...'Aa0Bb1Cc2Zz9DEFGHIJKLMNOPQRSTUVWXYdefghijklmnopqrstuvwxy345678-'].find(value=>matches.test(value));
        } catch { return null; }
      }
      const n=count===undefined ? (repeat==='*' || repeat==='?' ? 0 : 1) : Number(count);
      if (char===undefined || sample.length+n>32) return null;
      sample+=char.repeat(n);
      rest=rest.slice(token[0].length);
    }
    return sample;
  }

  function pick({node,constraints}) {
    if (!(node.localName==='textarea' || (node.localName==='input' &&
      /^(?:text|search|tel|email|url|number|date|month|week|time|datetime-local)$/.test(node.type)))) return {reason:'unsupported-control'};
    const sample=document.createElement(node.localName);
    for (const attr of ['type','required','pattern','multiple','min','max','step','minlength','maxlength'])
      if (node.hasAttribute(attr)) sample.setAttribute(attr,node.getAttribute(attr));
    const typed=({email:'probe@example.invalid',url:'https://example.invalid/',number:'1',date:'2000-01-01',
      month:'2000-01',week:'2000-W01',time:'12:00','datetime-local':'2000-01-01T12:00'})[node.type];
    const constructed=fromPattern(node.getAttribute('pattern'));
    const sized='a'.repeat(Math.min(32,Math.max(1,node.minLength)));
    let best=null;
    for (const value of new Set([constructed,typed,'sample','Aa0','00000','12345','000-000-0000','A','0','!',sized,''])) {
      if (value==null || (value && ((node.maxLength>=0 && value.length>node.maxLength) || value.length<node.minLength))) continue;
      sample.value=value;
      if (sample.value!==value) continue; // Do not confuse sanitization to empty with type mismatch.
      if (mode==='valid' && sample.validity.valid && value) return {value};
      const violations=flagsOf(sample,constraints);
      const score=violations.reduce((total,flag)=>total+(flag==='valueMissing'?1:2),0);
      if (mode==='invalid' && score>(best?.score ?? 0)) best={value,score};
    }
    return best ?? {reason:mode==='valid'?'no-valid-sample':'no-invalid-sample'};
  }

  const plan=fields.map(field=>({...field,...pick(field)}));
  const describe=field=>({...shape(field),...(field.reason ? {reason:field.reason} :
    {violations:flagsOf(field.node,field.constraints),unexercised:mode==='invalid' ?
      field.constraints.filter(flag=>!field.node.validity[flag]) : []})});
  const report=(status,reason)=>({status,...(reason ? {reason} : {}),fields:plan.map(describe)});
  if (mode==='valid' && plan.some(field=>field.reason)) return report('skipped','incomplete-valid-sample');
  const writes=plan.filter(field=>!field.reason);
  if (!writes.length) return report('skipped','no-synthetic-sample');
  for (const {node,value} of writes) node.value=value;
  for (const {node} of writes) {
    node.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
    node.dispatchEvent(new Event('change',{bubbles:true}));
  }
  // Page listeners can rewrite values or constraints. Recheck live validity
  // without firing invalid events (unlike checkValidity/reportValidity).
  if (writes.some(({node,value})=>node.form!==form || !node.willValidate || node.value!==value) ||
      (mode==='valid' && [...form.elements].some(node=>node.willValidate && !node.validity.valid)) ||
      (mode==='invalid' && !writes.some(({node,constraints})=>flagsOf(node,constraints).length)))
    return report('skipped','live-state-mismatch');
  return report('probed');
}

async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('FIXTURE_EVALUATION_TIMEOUT')),evaluationTimeout);
    })]);
  } finally { clearTimeout(timer); }
}

// Use separate browser contexts so even storage and cookies cannot persist across probes.
async function fresh(browser, origin, path, prepare, observe) {
  const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
  try {
    context.setDefaultTimeout(timeout);
    await context.routeWebSocket('**/*', socket=>socket.close());
    const page=await context.newPage();
    const shellUrl=origin+shellPath;
    const fixtureUrl=origin+path;
    let shellAllowed=true, fixtureAllowed=false, frame;
    const directory=path.slice(0,path.lastIndexOf('/')+1);
    await context.route('**/*', route=>{
      const req=route.request();
      const url=new URL(req.url());
      if (req.method()!=='GET' || url.origin!==origin || url.search) return route.abort();
      if (req.isNavigationRequest()) {
        if (shellAllowed && url.href===shellUrl && req.frame()===page.mainFrame()) {
          shellAllowed=false;
          return route.continue();
        }
        if (fixtureAllowed && url.href===fixtureUrl && req.frame()===frame) {
          fixtureAllowed=false;
          return route.continue();
        }
        return route.abort();
      }
      if (!assetKinds.has(req.resourceType())) return route.abort();
      const asset=url.pathname.slice(directory.length);
      if (collectors.has(url.pathname) || (url.pathname.startsWith(directory) && safeAssetPath(asset) && assetExtension(asset))) return route.continue();
      return route.abort();
    });
    const shell=await page.goto(shellUrl,{waitUntil:'load'});
    if (!shell?.ok()) throw new Error('HARNESS_LOAD_FAILED');
    frame=await (await page.locator('iframe').elementHandle()).contentFrame();
    fixtureAllowed=true;
    const response=await frame.goto(fixtureUrl,{waitUntil:'load'});
    if (!response?.ok() || frame.url()!==fixtureUrl) throw new Error('FIXTURE_LOAD_FAILED');
    if (prepare) await bounded(prepare(frame,page));
    // Load with an absolute URL even for deeply nested external fixtures.
    await bounded(frame.addScriptTag({url:origin+'/axe.min.js'}));
    const call=(op,arg)=>bounded(page.evaluate(async ({op,arg})=>{
      const collector=await import('/collector.js');
      const doc=document.querySelector('iframe').contentDocument;
      const visibleDialogs=()=>[...doc.querySelectorAll('dialog,[role~="dialog"],[role~="alertdialog"]')].filter(dialog=>
        (dialog.localName!=='dialog' || dialog.open) && dialog.checkVisibility({checkVisibilityCSS:true}));
      switch (op) {
        case 'snapshot': return collector.snapshotFixture(doc);
        case 'targets': return collector.actionTargets(doc);
        case 'begin': {
          const {target,formProbe}=arg;
          const probe=collector.beginProbe(doc,target);
          const action=doc.querySelector(target);
          const form=formProbe && ['submit','image'].includes(action.type) ? action.form : null;
          let click, submitted=false, invalid=false;
          const onClick=event=>{ if (event.composedPath().includes(action)) click=event; };
          const onSubmit=event=>{ if (event.target===form) submitted=true; };
          const onInvalid=event=>{ if (event.target.form===form) invalid=true; };
          if (form) {
            doc.addEventListener('click',onClick,true);
            doc.addEventListener('submit',onSubmit,true);
            doc.addEventListener('invalid',onInvalid,true);
          }
          window.__fixproofProbe={probe,dialogs:new Set(visibleDialogs()),release() {
            doc.removeEventListener('click',onClick,true);
            doc.removeEventListener('submit',onSubmit,true);
            doc.removeEventListener('invalid',onInvalid,true);
          }, submission() {
            if (submitted) return 'observed-submit';
            if (invalid) return 'observed-native-validation';
            if (!form || !click || click.defaultPrevented || action.form!==form) return null;
            if (!form.noValidate && !action.formNoValidate && [...form.elements].some(node=>node.willValidate && !node.validity.valid))
              return 'native-validation-unobserved';
            // This sandbox disallows native submission before Chromium can emit
            // submit. Dispatch only the inert event for scripted handlers; do not
            // call submit/requestSubmit or emulate a native validation popup.
            form.dispatchEvent(new doc.defaultView.SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:action}));
            return 'synthetic-submit';
          }};
          break;
        }
        case 'submission': return window.__fixproofProbe.submission();
        case 'end': {
          const {probe,dialogs,release}=window.__fixproofProbe;
          try {
            const result=probe.end();
            return Object.hasOwn(result,'openedDialog') ? result :
              {...result,openedDialog:visibleDialogs().some(dialog=>!dialogs.has(dialog))};
          }
          finally { release(); delete window.__fixproofProbe; }
        }
        case 'abort': window.__fixproofProbe?.release(); window.__fixproofProbe?.probe.abort(); delete window.__fixproofProbe; break;
        case 'compare': return collector.compareActivation(...arg);
        case 'focus': {
          const dialog=doc.querySelector(arg);
          return {focused:collector.activeSelector(doc),inside:Boolean(dialog && doc.activeElement!==doc.body && dialog.contains(doc.activeElement)),visible:Boolean(dialog?.checkVisibility({checkVisibilityCSS:true}))};
        }
      }
    },{op,arg}));
    return await observe({page,frame,call});
  } finally { await context.close(); }
}

async function dialogObservations({page,frame,call},dialog,opener,preferEscape) {
  const {target,tabStops,closeControls}=dialog;
  const read=()=>call('focus',target);
  const delay=()=>new Promise(resolve=>setTimeout(resolve,settleMs));
  const findings=[];
  const observations=[];
  const focus=async selector=>{
    const node=frame.locator(selector);
    if (!(await node.isVisible())) return false;
    await node.focus();
    return true;
  };
  for (const [edge,key] of [[tabStops.at(-1),'Tab'],[tabStops[0],'Shift+Tab']]) {
    if (!edge || !(await focus(edge))) continue;
    const before=await read();
    if (!before.inside) continue;
    await page.keyboard.press(key);
    observations.push({action:key,start:edge,...await read()});
  }
  // Chromium may move briefly to browser chrome, leaving no focused DOM element.
  // Count focus reaching an actual element outside the dialog, not that absence.
  const escapes=observations.filter(row=>row.visible && !row.inside && row.focused!==null);
  if (escapes.length) findings.push({check:'dialog-trap',target,observed:escapes});

  let state=await read();
  async function escape() {
    if (!state.visible) return;
    if (!state.inside && tabStops.length) await focus(tabStops[0]);
    if ((await read()).inside) {
      await page.keyboard.press('Escape');
      await delay();
      state=await read();
      observations.push({action:'Escape',...state});
    }
  }
  if (preferEscape) await escape();
  for (const selector of closeControls.slice(0,4)) {
    if (!state.visible) break;
    const node=frame.locator(selector);
    if (!(await node.isVisible()) || !(await node.isEnabled())) continue;
    await node.click();
    await delay();
    state=await read();
    observations.push({action:'close control',control:selector,...state});
  }
  if (!preferEscape) await escape();
  // With no observed close, restoration is unknown rather than a failed restoration.
  const closed=observations.find(row=>['Escape','close control'].includes(row.action) && !row.visible);
  if (closed && closed.focused!==opener) findings.push({check:'dialog-return',target,observed:{opener,...closed}});
  return {findings,observations};
}

// Only positive outputs from the existing post-action checks may add to the hybrid arm.
function positiveProbeFinding({check,observed}) {
  return !!observed && check!=='keyboard-toggle' &&
    (check!=='dialog-return' || observed.focused!=null) &&
    (check!=='dialog-entry' || observed.focus!=null);
}

export async function runFixture(page,base,key,{fixture,prepare,requested=[],corroborate=false,external=fixture!==undefined}={}) {
  const url=new URL(base);
  if (url.protocol!=='http:' || url.hostname!=='127.0.0.1' || !url.port || url.username || url.password || url.pathname!=='/' || url.search || url.hash) throw new Error('LOOPBACK_LEASE_REQUIRED');
  // Explicit fixture paths are relative within the external root; keys are output identifiers only.
  const file=fixture ?? `${key}.html`;
  if (!safeFixturePath(file)) throw new Error('UNSAFE_FIXTURE_PATH');
  if (!Array.isArray(requested) || requested.length>5) throw new Error('PROBE_PLAN_LIMIT');
  const path=(external?externalPrefix:defaultPrefix)+file;
  const browser=page.context().browser();
  const withFresh=observe=>fresh(browser,url.origin,path,prepare,observe);
  const [pre,targets]=await withFresh(async ({call})=>[await call('snapshot'),await call('targets')]);
  const findings=[...pre.findings];
  const observations=[];
  const axe=[{state:'initial',violations:pre.axe}];
  const forms=[];
  const performed=[];
  let formTargets=0;
  const candidates=targets.slice(0,probeLimit);
  const probe=(target,activation,pointer,mode='blank',planned=false,isolated=false)=>withFresh(async state=>{
    const {page,frame,call}=state;
    const node=frame.locator(target);
    const form=await bounded(frame.evaluate(prepareForm,{target,mode}));
    if (mode!=='blank' && form?.status!=='probed') {
      const skipped=form ?? {status:'skipped',reason:'form-target-changed',fields:[]};
      if(isolated) return {skipped:skipped.reason};
      forms.push({target,mode,...skipped});
      return null;
    }
    if(isolated && activation!=='pointer'){
      await node.focus();
      if((await call('focus',target)).focused!==target) return {skipped:'target-not-focused'};
    }
    const observeSubmission=form?.status==='probed' && !form.sensitive;
    await call('begin',{target,formProbe:observeSubmission});
    let result,formSubmission;
    try {
      if (activation==='pointer') await node.click();
      else { if(!isolated) await node.focus(); await page.keyboard.press(activation); }
      if (observeSubmission) formSubmission=await call('submission');
      await new Promise(resolve=>setTimeout(resolve,settleMs));
      result=await call('end');
    } finally { if (!result) await call('abort').catch(()=>{}); }
    if (pointer) result.activationFinding=await call('compare',[pointer,result,target]);
    if (!isolated && result.openedDialog) axe.push({state:'dialog-open',opener:target,activation,violations:(await call('snapshot')).axe});
    if (!isolated && result.dialog) {
      const dialog=await dialogObservations(state,result.dialog,target,activation!=='pointer');
      findings.push(...dialog.findings);
      result.dialogObservations=dialog.observations;
    }
    const formMode=form?.mode ?? mode;
    const observation={action:activation,target,planned,evidence:result.evidence,dialog:result.dialog,dialogObservations:result.dialogObservations,
      ...(form ? {formMode,formInputs:form.fields,formSubmission} : {})};
    if(isolated) return {...observation,findings:result.findings};
    findings.push(...result.findings);
    if (form && activation==='pointer') forms.push({target,...form,mode:formMode,submission:formSubmission});
    observations.push(observation);
    return {...result,formProbe:form};
  });
  for (const target of candidates) {
    const pointer=await probe(target,'pointer');
    const enter=await probe(target,'Enter',pointer);
    if (enter.activationFinding) {
      const space=await probe(target,'Space',pointer);
      if (space.activationFinding) findings.push(enter.activationFinding);
    }
    if (pointer.formProbe) {
      if (pointer.formProbe.status==='probed' && formTargets<formTargetLimit) {
        formTargets++;
        await probe(target,'pointer',null,'invalid');
        await probe(target,'pointer',null,'valid');
      } else {
        for (const mode of ['invalid','valid']) forms.push({target,mode,status:'skipped',reason:pointer.formProbe.reason ?? 'form-target-limit',fields:[]});
      }
    }
    for(const step of (corroborate?[]:requested.filter(s=>s.target===target))) {
      if(step.action==='submit-invalid'||step.action==='submit-valid') {
        if(pointer.formProbe?.status==='probed') await probe(target,'Enter',null,step.action==='submit-invalid'?'invalid':'valid',true);
      } else if(['pointer','Enter','Space','Tab','Shift+Tab','Escape'].includes(step.action)) {
        await probe(target,step.action,null,'blank',true);
      }
    }
  }
  if(corroborate) for(const [stepIndex,requestedStep] of requested.entries()) {
    const {target,action,valueMode}=requestedStep;
    const receipt={stepIndex,requestedStep};
    const mode=action==='submit-invalid'?'invalid':action==='submit-valid'?'valid':'blank';
    if(!candidates.includes(target) || valueMode!==(mode==='blank'?'none':mode) ||
        (mode==='blank' ? !['pointer','Enter','Space'].includes(action) :
          !forms.some(row=>row.target===target&&row.mode===mode&&row.status==='probed'))) {
      performed.push({...receipt,status:'skipped',reason:'step-not-admitted-in-fresh-fixture'});
      continue;
    }
    const replay=()=>probe(target,mode==='blank'?action:'Enter',null,mode,true,true);
    let primary,repeat;
    try {
      primary=await replay();
      if(primary.skipped){performed.push({...receipt,status:'skipped',reason:primary.skipped});continue;}
      // A newly observed pair needs a positive witness in another clean context.
      repeat=await replay();
    } catch {
      performed.push({...primary,...receipt,status:'error',reason:'probe-execution-failed',primary});
      continue;
    }
    const id=row=>JSON.stringify([row.check,row.target]);
    const repeatPairs=new Set((repeat.findings??[]).filter(positiveProbeFinding).map(id));
    const corroborated=primary.findings.filter(row=>positiveProbeFinding(row)&&repeatPairs.has(id(row)));
    performed.push({...primary,...receipt,status:corroborated.length?'corroborated':'unconfirmed',repeat,corroborated});
  }
  const unique=new Map();
  for (const row of findings) {
    const id=JSON.stringify([row.check,row.target]);
    if (!unique.has(id)) unique.set(id,row);
  }
  return {key,findings:[...unique.values()],observations,axe,initial:pre.elements,...(corroborate?{performed}:{}),
    coverage:{candidates:targets.length,probed:Math.min(targets.length,probeLimit),settleMs,formTargetLimit,forms}};
}
