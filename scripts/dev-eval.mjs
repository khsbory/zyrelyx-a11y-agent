import { mkdir, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { shellPath } from './local.mjs';

const specs = new Map([
  ['form',{recipe:'form-name-validation',target:'#email',checks:['field-name','error-focus','error-description','invalid-state']}],
  ['modal',{recipe:'modal-name-focus',target:'#preferences',checks:['dialog-name','dialog-entry','dialog-trap','dialog-return']}],
]);
const paths = new Set(['/dev-repair.js','/collector.js','/dom-accessibility.js','/axe.min.js','/fixtures/fixture.js']);
export const developmentRepairCount = specs.size;
const id = ({check,target}) => JSON.stringify([check,target]);
const empty = (status,extra) => ({status,verified:false,taskRecovered:false,verifiedPairs:[],...extra});

// Live hypothesis and repair requests use the very same exclusive daily slots.
export const localReserve = cacheRoot => async cap => {
  const folder = resolve(cacheRoot,'fixproof-model-budget',new Date().toISOString().slice(0,10));
  await mkdir(folder,{recursive:true});
  for (let slot=1;slot<=cap;slot++) {
    try { const handle = await open(resolve(folder,`${slot}.slot`),'wx'); await handle.close(); return true; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  return false;
};

export async function mockDevelopmentRepairProvider({candidates}) { return {recipe:candidates[0]}; }

function auditChanges(before,after) {
  const differences = [];
  for (const state of Object.keys(before)) {
    const old = new Set(before[state].map(value => JSON.stringify(value)));
    for (const finding of after[state]) if (!old.has(JSON.stringify(finding))) differences.push({state,...finding});
  }
  return differences;
}

export function creditDevelopmentRepair(agent,repair) {
  if (!(repair.verified && repair.taskRecovered)) return [];
  const verified = new Set(repair.verifiedPairs.map(id));
  const grounded = new Set(repair.grounded.map(id));
  const credited = [];
  for (const row of agent.confirmed) if (verified.has(id(row)) && grounded.has(id(row))) {
    row.verified = row.taskRecovered = true;
    credited.push({check:row.check,target:row.target});
  }
  return credited;
}

async function openFixture({browser,base,kind}) {
  const url = new URL(base);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.href !== base ||
      url.pathname !== '/' || url.search || url.hash) throw new Error('LOOPBACK_LEASE_REQUIRED');
  const context = await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
  try {
    context.setDefaultTimeout(3000);
    await context.routeWebSocket('**/*', socket => socket.close());
    const page = await context.newPage();
    const shellUrl = url.origin+shellPath;
    const fixtureUrl = url.origin+`/fixtures/${kind}.html`;
    let frame,shellPending=true,fixturePending=true;
    await context.route('**/*',route => {
      const request = route.request();
      const target = new URL(request.url());
      if (request.method() !== 'GET' || target.origin !== url.origin || target.search) return route.abort();
      if (request.isNavigationRequest()) {
        if (shellPending && target.href === shellUrl && request.frame() === page.mainFrame()) {
          shellPending=false;
          return route.continue();
        }
        if (fixturePending && target.href === fixtureUrl && frame && request.frame() === frame) {
          fixturePending=false;
          return route.continue();
        }
        return route.abort();
      }
      return request.resourceType() === 'script' && paths.has(target.pathname) ? route.continue() : route.abort();
    });
    if (!(await page.goto(shellUrl))?.ok()) throw new Error('HARNESS_LOAD_FAILED');
    frame = await (await page.locator('iframe').elementHandle()).contentFrame();
    if (!(await frame.goto(fixtureUrl))?.ok() || frame.url() !== fixtureUrl) throw new Error('FIXTURE_LOAD_FAILED');
    return {page,frame,close:()=>context.close()};
  } catch (error) { await context.close(); throw error; }
}

async function call(page,kind,action,proposal) {
  let timer;
  const evaluation = page.evaluate(async ({kind,action,proposal}) => {
    const { collectRepair, prepareRepair, checkRepair } = await import('/dev-repair.js');
    const doc = document.querySelector('iframe').contentDocument;
    if (action === 'collect') return collectRepair(doc,kind);
    if (action === 'prepare') {
      window.repairEdit = prepareRepair(doc,kind,proposal);
      return window.repairEdit.diff;
    }
    if (action === 'apply') return window.repairEdit.apply();
    if (action === 'rollback') { window.repairEdit.rollback(); return collectRepair(doc,kind); }
    if (action === 'check') return checkRepair(doc,kind);
    const { snapshotFixture } = await import('/collector.js');
    const { findings,axe } = await snapshotFixture(doc);
    return [...findings.map(({check,target}) => ({source:'collector',check,target})),
      ...axe.flatMap(({id:check,nodes}) => nodes.map(({target}) => ({source:'axe',check,target})))];
  },{kind,action,proposal});
  try {
    return await Promise.race([evaluation,new Promise((_,reject) => {
      timer = setTimeout(() => reject(new Error('REPAIR_EVALUATION_TIMEOUT')),6000);
    })]);
  } finally { clearTimeout(timer); }
}

async function keyboardRun({page,frame},kind,{repaired=false}={}) {
  const scan = () => call(page,kind,'scan');
  const audit = {initial:await scan()};
  const key = key => page.keyboard.press(key);
  const focus = selector => frame.locator(selector).focus();
  const active = () => frame.evaluate(() => document.activeElement?.id || null);
  let probe;
  if (kind === 'form') {
    await focus('#email');
    await key('Tab');
    await key('Enter');
    let submission = 'trusted-keyboard';
    if (!repaired && await frame.locator('#email-error').isHidden()) {
      // Native form submission is denied in the audit iframe. Exercise the
      // frozen handler only for an apples-to-apples baseline validation scan.
      // This event is never used as repair verification or keyboard task proof.
      submission = 'inert-baseline-submit';
      await frame.evaluate(() => {
        const send = document.getElementById('send');
        if (document.activeElement === send) send.form.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:send}));
      });
    }
    probe = {submission,focusAfterInvalid:await active(),errorVisible:await frame.locator('#email-error').isVisible()};
    audit.active = await scan();
    const observation = await call(page,kind,'collect');
    // The seed leaves focus on Send. Reposition only in the baseline so the
    // same valid submission attempt can be scanned; do not award task proof.
    if (!repaired) await focus('#email');
    await page.keyboard.insertText('probe@example.invalid');
    await key('Tab');
    await key('Enter');
    probe.errorVisibleAfterCorrection = await frame.locator('#email-error').isVisible();
    audit.finished = await scan();
    return {audit,probe,observation};
  }
  await focus('#open-dialog');
  await key('Enter');
  probe = {entry:await active()};
  audit.active = await scan();
  const observation = await call(page,kind,'collect');
  if (repaired) {
    await key('Shift+Tab');
    probe.wrapBackward = await active();
    await key('Tab');
    probe.wrapForward = await active();
    await key('Tab');
  } else {
    await focus('#first-dialog');
    await key('Shift+Tab');
    probe.wrapBackward = await active();
    await focus('#close-dialog');
    await key('Tab');
    probe.wrapForward = await active();
    await focus('#close-dialog');
  }
  await key('Enter');
  probe.closeReturn = await active();
  audit.finished = await scan();
  return {audit,probe,observation};
}

export async function runDevelopmentRepair({browser,base,key,fixture,agent,provider}) {
  const spec = specs.get(key);
  if (!spec || fixture !== `${key}.html`) return empty('unsupported');
  if (agent?.status !== 'ok') return empty('diagnostic-unavailable');
  const grounded = agent.confirmed.filter(row => row.target === spec.target && spec.checks.includes(row.check)).map(({check,target}) => ({check,target}));
  if (!grounded.length) return empty('no-grounded-finding');
  let baseline,proposal,diff,repair,attempted,baselinePage,repairedPage,stage='baseline';
  try {
    baselinePage = await openFixture({browser,base,kind:key});
    baseline = await keyboardRun(baselinePage,key);
    await baselinePage.close();
    baselinePage = undefined;
    const {candidates,evidence} = baseline.observation;
    if (candidates.length !== 1 || candidates[0] !== spec.recipe || evidence.target !== spec.target ||
        (key === 'form' ? !baseline.probe.errorVisible : !evidence.open)) return empty('fixture-not-repairable',{grounded,baseline});
    stage = 'proposal';
    proposal = await provider({kind:key,candidates,evidence:{...evidence,confirmed:grounded,interaction:baseline.probe}});
    if (!proposal || typeof proposal !== 'object' || Reflect.ownKeys(proposal).length !== 1 || proposal.recipe !== spec.recipe)
      return empty('unavailable',{error:'MODEL_SCHEMA',grounded,baseline});
    stage = 'retest';
    repairedPage = await openFixture({browser,base,kind:key});
    diff = await call(repairedPage.page,key,'prepare',proposal);
    await call(repairedPage.page,key,'apply');
    repair = await keyboardRun(repairedPage,key,{repaired:true});
    attempted = await call(repairedPage.page,key,'check');
    const newIssues = auditChanges(baseline.audit,repair.audit);
    const details = {grounded,proposal,diff,baseline,repaired:repair,attempted,newIssues};
    if (newIssues.length || !attempted.verified || !attempted.taskRecovered) {
      const final = await call(repairedPage.page,key,'rollback');
      return empty('not-verified',{...details,final});
    }
    return {...details,status:'verified',verified:attempted.verified,taskRecovered:attempted.taskRecovered,verifiedPairs:attempted.verifiedPairs};
  } catch (error) {
    const modelCode = /^MODEL_[A-Z_]+$/.test(error?.message) ? error.message : null;
    return empty('unavailable',{error:stage === 'proposal' ? (modelCode ?? 'MODEL_ERROR') : 'REPAIR_BROWSER_ERROR',stage,grounded,baseline,proposal,diff});
  } finally {
    await Promise.all([baselinePage?.close(),repairedPage?.close()]);
  }
}
