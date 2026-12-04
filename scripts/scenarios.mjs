import { assetExtension, externalPrefix, safeAssetPath, safeFixturePath, shellPath } from './local.mjs';

const timeout=3000;
const evaluationTimeout=6000;
const settleMs=120;
const probeLimit=24;
const defaultPrefix='/fixtures/';
const collectors=new Set(['/collector.js','/dom-accessibility.js','/axe.min.js']);
const assetKinds=new Set(['script','stylesheet','image','font']);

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
        case 'begin': window.__fixproofProbe={probe:collector.beginProbe(doc,arg),dialogs:new Set(visibleDialogs())}; break;
        case 'end': {
          const {probe,dialogs}=window.__fixproofProbe;
          try { return {...probe.end(),openedDialog:visibleDialogs().some(dialog=>!dialogs.has(dialog))}; }
          finally { delete window.__fixproofProbe; }
        }
        case 'abort': window.__fixproofProbe?.probe.abort(); delete window.__fixproofProbe; break;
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

export async function runFixture(page,base,key,{fixture,prepare,external=fixture!==undefined}={}) {
  const url=new URL(base);
  if (url.protocol!=='http:' || url.hostname!=='127.0.0.1' || !url.port || url.username || url.password || url.pathname!=='/' || url.search || url.hash) throw new Error('LOOPBACK_LEASE_REQUIRED');
  // Explicit fixture paths are relative within the external root; keys are output identifiers only.
  const file=fixture ?? `${key}.html`;
  if (!safeFixturePath(file)) throw new Error('UNSAFE_FIXTURE_PATH');
  const path=(external?externalPrefix:defaultPrefix)+file;
  const browser=page.context().browser();
  const withFresh=observe=>fresh(browser,url.origin,path,prepare,observe);
  const [pre,targets]=await withFresh(async ({call})=>[await call('snapshot'),await call('targets')]);
  const findings=[...pre.findings];
  const observations=[];
  const axe=[{state:'initial',violations:pre.axe}];
  for (const target of targets.slice(0,probeLimit)) {
    const probe=(activation,pointer)=>withFresh(async state=>{
      const {page,frame,call}=state;
      const node=frame.locator(target);
      await call('begin',target);
      let result;
      try {
        if (activation==='pointer') await node.click();
        else { await node.focus(); await page.keyboard.press(activation); }
        await new Promise(resolve=>setTimeout(resolve,settleMs));
        result=await call('end');
      } finally { if (!result) await call('abort').catch(()=>{}); }
      if (pointer) result.activationFinding=await call('compare',[pointer,result,target]);
      if (result.openedDialog) axe.push({state:'dialog-open',opener:target,activation,violations:(await call('snapshot')).axe});
      if (result.dialog) {
        const dialog=await dialogObservations(state,result.dialog,target,activation!=='pointer');
        findings.push(...dialog.findings);
        result.dialogObservations=dialog.observations;
      }
      findings.push(...result.findings);
      observations.push({action:activation,target,evidence:result.evidence,dialog:result.dialog,dialogObservations:result.dialogObservations});
      return result;
    });
    const pointer=await probe('pointer');
    const enter=await probe('Enter',pointer);
    if (enter.activationFinding) {
      const space=await probe('Space',pointer);
      if (space.activationFinding) findings.push(enter.activationFinding);
    }
  }
  const unique=new Map();
  for (const row of findings) {
    const id=JSON.stringify([row.check,row.target]);
    if (!unique.has(id)) unique.set(id,row);
  }
  return {key,findings:[...unique.values()],observations,axe,initial:pre.elements,coverage:{candidates:targets.length,probed:Math.min(targets.length,probeLimit),settleMs}};
}
