import { beginProbe, compareActivation, semantic } from './collector.js';

const SESSIONS = new WeakMap();
const checks = {
  'expanded-state': 'setExpanded', 'pressed-state': 'setPressed',
  'status-live': 'makeLiveRegion', 'status-hidden': 'makeLiveRegion',
  'keyboard-toggle': 'makeKeyboardOperable',
};
const keys = ['Enter', 'Space'];
const nativeActivation = 'button,input,select,textarea,a[href],area[href],summary,label,[contenteditable]';
const unavailable = ':disabled,[aria-disabled="true" i],[aria-hidden="true" i],[inert]';
const nonWitness = 'html,body,head,script,style,template,link,meta';
const policy = value => ['polite', 'assertive'].includes(value?.toLowerCase());
const clean = text => text?.replace(/\s+/g, ' ').trim() ?? '';
const bounded = text => clean(text).slice(0, 240);
const selectorAllowed = value => typeof value === 'string' && value.length <= 512 && value.length > 0 &&
  !/^\s|[\x00-\x1f\x7f]/u.test(value) && !/[<{}]/u.test(value.replace(/\\./gu, ''));
const changed = row => row && row.before !== row.after;
const evidenceOf = row => row?.evidence;
const activeFor = (records, target, action) => records.filter(row =>
  row.action === action && row.target === target && evidenceOf(row)?.target === target && !evidenceOf(row)?.aborted);
const visibility = (node, opacity = true) => Boolean(node?.isConnected &&
  node.checkVisibility({ visibilityProperty:true, opacityProperty:opacity }) && !node.closest('[aria-hidden="true" i],[inert]'));
const exact = (obj, names) => obj && typeof obj === 'object' && Reflect.ownKeys(obj).length === names.length &&
  names.every(name => Object.getOwnPropertyDescriptor(obj, name)?.enumerable && Object.hasOwn(Object.getOwnPropertyDescriptor(obj, name), 'value'));
const reject = reason => { throw new Error(`GENERIC_REPAIR_${reason}`); };

function bind(doc, selector) {
  if (!selectorAllowed(selector)) return null;
  try {
    const nodes = doc.querySelectorAll(selector);
    const node = nodes.length === 1 ? nodes[0] : null;
    return node && node.namespaceURI === 'http://www.w3.org/1999/xhtml' && !node.matches(nonWitness) ? node : null;
  } catch { return null; }
}

function changeAt(record, target, property) {
  return evidenceOf(record)?.changes?.find(row => row.target === target && row.property === property && changed(row));
}

function control(node) {
  return Boolean(node && visibility(node) && !node.closest(unavailable) &&
    !node.isContentEditable && !node.matches('input:not([type="button" i]),select,textarea') &&
    !(node.form && ['submit','reset','image'].includes(node.type)) &&
    (node.matches('button,input[type="button" i]') || semantic(node).role === 'button' ||
      (node.matches('span[tabindex],div[tabindex]') && node.tabIndex >= 0)));
}

function liveState(node) {
  if (!node || !visibility(node,false) || node.closest('[aria-busy="true" i]')) return null;
  for (let region = node; region; region = region.parentElement) {
    const mode = region.getAttribute('aria-live') ?? ({status:'polite', alert:'assertive', log:'polite'}[semantic(region).role]);
    if (mode == null) continue;
    const relevant = clean(region.getAttribute('aria-relevant')).toLowerCase().split(' ');
    return region === node && policy(mode) && visibility(region,false) &&
      (relevant.every(token => !token) || relevant.includes('all') || (relevant.includes('additions') && relevant.includes('text')))
      ? mode.toLowerCase() : null;
  }
  return null;
}

function statusWitness(node) {
  if (!node) return null;
  const exposedText = [node, ...node.querySelectorAll('*')].some(child => visibility(child,false) &&
    [...child.childNodes].some(text => text.nodeType === 3 && clean(text.data)));
  return { content:clean(node.textContent), exposedText, effective:liveState(node) };
}

function relatedState(node) {
  return { visible:visibility(node), expanded:node?.getAttribute('aria-expanded') ?? null,
    pressed:node?.getAttribute('aria-pressed') ?? null };
}

function semantics(node, selector, details) {
  const state = semantic(node);
  return { selector, role:state.role, name:bounded(state.name), text:bounded(state.text), ...details };
}

function expandedGround(doc, finding, records, element) {
  const observed = finding.observed;
  const row = observed?.controls?.length === 1 ? observed.controls[0] : null;
  const panel = bind(doc, row?.target);
  if (!row || !changed(row) || typeof row.before !== 'boolean' || typeof row.after !== 'boolean' ||
      !panel || panel.contains(element) || element.contains(panel) || visibility(panel) !== row.before ||
      element.getAttribute('aria-expanded') !== observed.before || observed.after === String(row.after)) return null;
  const first = records.find(record => ['pointer', ...keys].includes(record.action) && record.target === finding.target &&
    evidenceOf(record)?.target === finding.target && evidenceOf(record).action?.after?.expanded === observed.after &&
    ['visible','exposed'].some(prop => {
      const delta = changeAt(record, row.target, prop);
      return delta?.before === row.before && delta.after === row.after;
    }));
  return first ? { first, related:row.target, witness:{before:row.before,after:row.after},
    targetDetails:{expanded:observed.before}, relatedDetails:{visible:row.before,visibleAfter:row.after} } : null;
}

const emphasis = ['fontWeight','fontStyle','textDecorationLine'];
function computed(node) {
  if (!visibility(node)) return null;
  const style = node.ownerDocument.defaultView.getComputedStyle(node);
  return Object.fromEntries(emphasis.map(property => [property,style[property]]));
}

function intensity(property,value) {
  if (property === 'fontWeight') return Number(value);
  if (property === 'fontStyle') return /^(italic|oblique)/.test(value) ? 1 : 0;
  if (property === 'textDecorationLine') return /(?:^| )underline(?: |$)/.test(value) ? 1 : 0;
  return NaN;
}

function reversal(doc,target,records,element) {
  const [first,second] = activeFor(records,target,'pointer');
  if (!first?.generic?.trusted || !second?.generic?.trusted || element.hasAttribute('aria-expanded') ||
      element.matches('[aria-checked],[aria-selected],[aria-haspopup],[aria-current],[popovertarget]')) return null;
  // Reversible computed emphasis is evidence; one-shot and pure hover are not.
  const externalChange = row => row.target !== target || !['pressed','pressedSignal'].includes(row.property);
  if ([first,second].some(row => evidenceOf(row).form || row.openedDialog || evidenceOf(row).changes?.some(externalChange))) return null;
  const candidates = (first.generic.computed ?? []).filter(row => emphasis.includes(row.property) &&
    typeof row.before === 'string' && typeof row.after === 'string' && changed(row) &&
    intensity(row.property,row.before) !== intensity(row.property,row.after) &&
    (second.generic.computed ?? []).some(reverse => reverse.target === row.target && reverse.property === row.property &&
      reverse.before === row.after && reverse.after === row.before));
  const selectors = [...new Set(candidates.map(row => row.target))];
  if (selectors.length !== 1) return null;
  const related = bind(doc,selectors[0]);
  if (!related || (related !== element && (related.contains(element) || related.closest(nativeActivation) && !element.contains(related) ||
      related.querySelector(nativeActivation) || related.matches('[aria-hidden],[aria-live],[role]')))) return null;
  const current = computed(related);
  if (candidates.some(row => current?.[row.property] !== row.before)) return null;
  const {property,before,after} = candidates[0];
  const beforePressed = intensity(property,before) > intensity(property,after);
  if (candidates.some(row => beforePressed !== (intensity(row.property,row.before) > intensity(row.property,row.after)))) return null;
  const priorAria = evidenceOf(first).action?.before?.pressed;
  const afterAria = evidenceOf(first).action?.after?.pressed;
  if (priorAria === undefined || afterAria === undefined || element.getAttribute('aria-pressed') !== priorAria ||
      afterAria === String(!beforePressed) && evidenceOf(second).action?.after?.pressed === String(beforePressed)) return null;
  return {first, related:selectors[0], witness:{property,before,after,beforePressed},
    targetDetails:{pressed:priorAria}, relatedDetails:{computedProperty:property,observedBefore:before,observedAfter:after}, observed:{before:priorAria,after:afterAria}};
}

/** Optional confirmation for a collector that doesn't snapshot computed style. */
export function confirmGenericPressed(doc,target,observations) {
  const element = bind(doc,target);
  const proof = control(element) && reversal(doc,target,observations ?? [],element);
  return proof ? {check:'pressed-state',target,observed:proof.observed} : null;
}

function statusGround(doc,finding,records,node) {
  const {before,after} = finding.observed ?? {};
  if (typeof before !== 'string' || typeof after !== 'string' || !after || before === after || after.length > 1024 ||
      before.length > 1024 || clean(node.textContent) !== before || node.matches(nativeActivation) ||
      node.querySelector(`${nativeActivation},[tabindex],[role~="button"]`) || node.isContentEditable ||
      node.closest('dialog,[role~="dialog"],[aria-busy="true" i],[inert]')) return null;
  const hidden = finding.check === 'status-hidden';
  const ownHidden = node.hasAttribute('hidden') && node.getAttribute('hidden').toLowerCase() !== 'until-found';
  const ownAriaHidden = node.getAttribute('aria-hidden')?.toLowerCase() === 'true';
  if (hidden ? (!ownHidden && !ownAriaHidden || !visibility(node.parentElement,false) ||
      (!ownHidden && !node.checkVisibility({visibilityProperty:true}))) : !visibility(node,false)) return null;
  const matchingFinding = record => record.findings?.some(row => row.check === finding.check && row.target === finding.target &&
    row.observed?.before === before && row.observed?.after === after);
  const first = records.find(record => {
    const trigger = bind(doc,record.target);
    if (!['pointer',...keys].includes(record.action) || evidenceOf(record)?.target !== record.target ||
        !control(trigger) || trigger.contains(node) || node.contains(trigger) || evidenceOf(record).aborted) return false;
    const text = changeAt(record,finding.target,'text');
    return matchingFinding(record) || text?.before === before && text.after === after ||
      evidenceOf(record).mutations?.some(row => ['childList','characterData'].includes(row.type) &&
        (row.target === finding.target || node.contains(bind(doc,row.target))));
  });
  if (!first) return null;
  return {first, related:null, witness:{before,after,ownHidden,ownAriaHidden},
    targetDetails:{live:semantic(node).live,exposedBefore:visibility(node,false),observedText:bounded(after)}};
}

const keyboardProperties = new Set(['visible','exposed','presence','text','open','expanded','pressed','pressedSignal','checked','selected']);
const effects = record => evidenceOf(record).changes?.filter(row => keyboardProperties.has(row.property) && changed(row) &&
  selectorAllowed(row.target) && row.target !== 'body' && row.target !== 'html' &&
  ![row.before,row.after].some(value => typeof value === 'string' && value.length > 1024)) ?? [];
const sameDelta = (a,b) => a.target === b.target && a.property === b.property && a.before === b.before && a.after === b.after;

function keyboardGround(doc,finding,records,node) {
  if (node.matches(nativeActivation) || semantic(node).role !== 'button' || node.querySelector(nativeActivation)) return null;
  const pointer = activeFor(records,finding.target,'pointer')[0];
  const keyboard = keys.map(key => activeFor(records,finding.target,key)[0]);
  if (!evidenceOf(pointer)?.changed || evidenceOf(pointer).form || pointer.openedDialog ||
      !keyboard.every(row => row && !evidenceOf(row).changed && compareActivation(pointer,row,finding.target))) return null;
  const changes = effects(pointer);
  if (!changes.length || changes.length > 32 || !changes.some(row => bind(doc,row.target))) return null;
  return {first:keyboard[0], related:null, witness:{changes},
    targetDetails:{pointerEffect:changes.map(row => `${row.property} at ${row.target}`).slice(0,4),keyboardBaselineChanged:false}};
}

/** Ground exactly one confirmed pair from a fresh, pre-activation document. */
export function collectGenericRepair(doc, { finding, observations } = {}) {
  const result = { nodes:[], findings:finding ? [finding] : [], task:null, trigger:null };
  const fail = reason => ({...result,reason});
  const op = Object.hasOwn(checks, finding?.check ?? '') ? checks[finding.check] : null;
  if (!op) return fail('unsupported-generic-finding');
  const element = bind(doc, finding.target);
  if (!element) return fail('finding-target-not-unique');
  const records = Array.isArray(observations) ? observations : [];
  if (op !== 'makeLiveRegion' && !control(element)) return fail('unsupported-action-target');
  let chosen, reason;
  if (op === 'setExpanded') {
    chosen = expandedGround(doc,finding,records,element);
    reason = 'no-unique-disclosure-visibility-witness';
  } else if (op === 'setPressed') {
    chosen = reversal(doc,finding.target,records,element);
    reason = 'no-reversible-pressed-witness';
    const observed = finding.observed;
    if (chosen && (observed?.before !== chosen.observed.before || observed?.after !== chosen.observed.after ||
        (typeof observed.visualBefore === 'boolean' && observed.visualBefore !== chosen.witness.beforePressed) ||
        (typeof observed.visualAfter === 'boolean' && observed.visualAfter === chosen.witness.beforePressed))) chosen = null;
  } else if (op === 'makeLiveRegion') {
    chosen = statusGround(doc,finding,records,element);
    reason = 'no-safe-existing-status-target-and-update';
  } else {
    chosen = keyboardGround(doc,finding,records,element);
    reason = 'no-unambiguous-pointer-and-keyboard-baseline';
  }
  if (!chosen) return fail(reason);
  const {first, related, witness, targetDetails, relatedDetails} = chosen;
  const sameNode = related === finding.target;
  return {...result, op, related, witness, trigger:{target:first.target,action:first.action},
    nodes:[semantics(element,finding.target,{...targetDetails,...(sameNode ? relatedDetails : {})}),
      ...(related && !sameNode ? [semantics(bind(doc,related),related,relatedDetails)] : [])]};
}

/** Pair this receipt with a real Playwright click/keypress; never fire the action here. */
export function beginGenericRepairProbe(doc, target, action = 'pointer', grounds = null) {
  const element = bind(doc,target);
  if (!element || !['pointer', ...keys].includes(action)) reject('UNSAFE_PROBE');
  const session = SESSIONS.get(doc);
  const plan = session?.grounds ?? grounds;
  const node = bind(doc,plan?.findings?.[0]?.target);
  const related = bind(doc,plan?.related);
  const capture = () => ({ node:relatedState(node), related:relatedState(related),
    style:plan?.op === 'setPressed' ? computed(related)?.[plan.witness.property] ?? null : null,
    status:plan?.op === 'makeLiveRegion' ? statusWitness(node) : null });
  const before = capture();
  // Keep only actual computed changes on DOM mutation targets, not a page style dump.
  const styleBefore = action === 'pointer' && !session ? new Map([...doc.querySelectorAll('body *')].slice(0,400)
    .filter(node => !node.matches(nonWitness)).map(node => [node,computed(node)])) : null;
  const { defaultView:win } = doc;
  const controller = new win.AbortController();
  let pointer = false, keydown = false, keyup = false;
  const matches = event => event.isTrusted && event.composedPath().includes(element);
  doc.addEventListener('click', event => { if (matches(event) && event.detail > 0) pointer = true; }, { capture:true,signal:controller.signal });
  for (const type of ['keydown','keyup']) doc.addEventListener(type, event => {
    if (action === 'pointer' || !matches(event) || doc.activeElement !== element || event.repeat ||
        event.key !== (action === 'Space' ? ' ' : action) || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    if (type === 'keydown') keydown = true;
    if (type === 'keyup' && keydown) keyup = true;
  }, { capture:true,signal:controller.signal });
  const probe = beginProbe(doc,target);
  const statusObserver = plan?.op === 'makeLiveRegion' && node ? new win.MutationObserver(() => { liveChanged = true; }) : null;
  let liveChanged = false;
  if (statusObserver) for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
    statusObserver.observe(ancestor,{attributes:true,attributeFilter:['aria-live','aria-relevant','aria-busy','aria-hidden','inert','hidden','role']});
  }
  let result;
  return { abort() { statusObserver?.disconnect(); controller.abort(); probe.abort(); }, end() {
    if (result) return result;
    liveChanged ||= Boolean(statusObserver?.takeRecords().length);
    statusObserver?.disconnect();
    controller.abort();
    const raw = probe.end();
    const computedChanges = [];
    if (styleBefore) {
      const selectors = new Set(raw.evidence.mutations?.filter(row => row.type === 'attributes' &&
        row.attribute && !row.attribute.startsWith('aria-')).map(row => row.target));
      for (const selector of [...selectors].slice(0,32)) {
        const element = bind(doc,selector);
        const beforeStyle = styleBefore.get(element), afterStyle = computed(element);
        if (!beforeStyle || !afterStyle) continue;
        for (const property of emphasis) if (beforeStyle[property] !== afterStyle[property]) {
          computedChanges.push({target:selector,property,before:beforeStyle[property],after:afterStyle[property]});
        }
      }
    }
    result = { ...raw, action, target, generic:{before,after:capture(),computed:computedChanges,liveChanged,
      trusted:action === 'pointer' ? pointer : keydown && keyup} };
    if (session && SESSIONS.get(doc) === session && session.grounds.trigger.target === target && session.records.length < 8) {
      result.generic.receipt = session.records.length + 1;
      session.records.push(result);
    }
    return result;
  } };
}

function valueFor(op, related, witness) {
  if (op === 'setExpanded') return String(visibility(related));
  const actual = computed(related)?.[witness.property];
  if (actual === witness.before) return String(witness.beforePressed);
  if (actual === witness.after) return String(!witness.beforePressed);
  return null;
}

function patchFor(doc, row, grounds) {
  const node = bind(doc,row.target);
  const {witness} = grounds;
  if (row.op === 'setExpanded') {
    const related = bind(doc,row.related);
    if (!control(node) || !related || visibility(related) !== witness.before ||
        node.getAttribute('aria-expanded') !== grounds.findings[0].observed.before) reject('GROUNDS_CHANGED');
    return new Map([['aria-expanded',valueFor(row.op,related,witness)]]);
  }
  if (row.op === 'setPressed') {
    if (!control(node) || computed(bind(doc,row.related))?.[witness.property] !== witness.before ||
        node.getAttribute('aria-pressed') !== grounds.findings[0].observed.before) reject('GROUNDS_CHANGED');
    return new Map([['aria-pressed',String(witness.beforePressed)]]);
  }
  if (row.op === 'makeLiveRegion') {
    if (clean(node.textContent) !== witness.before || node.closest('[inert],[aria-busy="true" i]') ||
        (witness.ownHidden && !node.hasAttribute('hidden')) ||
        (witness.ownAriaHidden && node.getAttribute('aria-hidden')?.toLowerCase() !== 'true')) reject('GROUNDS_CHANGED');
    const attrs = new Map([['aria-live',row.value]]);
    // Only remove explicitly evidenced masking on the output itself, never on ancestors.
    if (grounds.findings[0].check === 'status-hidden') {
      if (witness.ownHidden) attrs.set('hidden',null);
      if (witness.ownAriaHidden) attrs.set('aria-hidden',null);
    }
    return attrs;
  }
  if (row.op === 'makeKeyboardOperable') {
    if (!control(node) || node.matches(nativeActivation) || semantic(node).role !== 'button') reject('GROUNDS_CHANGED');
    return node.tabIndex < 0 ? new Map([['tabindex','0']]) : new Map();
  }
  reject('UNSUPPORTED_OPERATION');
}

function installKeyboard(doc, node, controller) {
  let space = false;
  const active = event => event.isTrusted && event.target === node && doc.activeElement === node && control(node) &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.defaultPrevented;
  doc.addEventListener('keydown',event => {
    if (!active(event) || !['Enter',' '].includes(event.key)) return;
    event.preventDefault();
    if (event.repeat) return;
    if (event.key === 'Enter') node.click();
    else space = true;
  },{signal:controller.signal});
  doc.addEventListener('keyup',event => {
    if (event.key !== ' ') return;
    const armed = space;
    space = false;
    if (!armed || !active(event)) return;
    event.preventDefault();
    node.click();
  },{signal:controller.signal});
  node.addEventListener('blur',() => { space = false; },{signal:controller.signal});
}

/** Compile only the allowed edit; do not run page actions until trusted input occurs. */
export function prepareGenericRepair(doc, proposal, grounds) {
  if (!exact(proposal, ['operations']) || !Array.isArray(proposal.operations) || proposal.operations.length !== 1 ||
      !exact(proposal.operations[0], ['op','target','related','value'])) reject('ONE_OPERATION_REQUIRED');
  const row = {...proposal.operations[0]};
  const pair = grounds?.findings?.length === 1 ? grounds.findings[0] : null;
  if (!pair || grounds.reason || !Object.hasOwn(checks,pair.check) || checks[pair.check] !== row.op ||
      row.op !== grounds.op || row.target !== pair.target || row.related !== grounds.related ||
      (row.op === 'makeLiveRegion' ? !['polite','assertive'].includes(row.value) : row.value !== null) ||
      ![row.target, row.related].filter(Boolean).every(selector => grounds.nodes?.some(entry => entry.selector === selector))) reject('UNGROUNDED_OPERATION');
  const node = bind(doc,row.target), related = bind(doc,row.related), trigger = bind(doc,grounds.trigger?.target);
  if (!node || !trigger || row.related && !related || !control(trigger)) reject('GROUNDS_CHANGED');
  const attrs = patchFor(doc,row,grounds);
  const original = new Map([...attrs.keys()].map(name => [name,node.getAttribute(name)]));
  const diff = [...attrs].map(([name,value]) => `${row.target}: ${name} ${JSON.stringify(original.get(name))} → ${JSON.stringify(value)}`).join('\n') +
    (row.related ? `\nMirror the observed state of ${row.related}` : '') +
    (row.op === 'makeKeyboardOperable' ? `\n${row.target}: route trusted Enter and Space to the existing activation` : '');
  let active;
  const set = (name,value) => value === null ? node.removeAttribute(name) : node.setAttribute(name,value);
  function rollback() {
    if (!active) return;
    active.controller.abort();
    active.observer?.disconnect();
    SESSIONS.delete(doc);
    active = null;
    for (const [name,value] of original) set(name,value);
  }
  return {diff, apply() {
    if (SESSIONS.has(doc)) reject('ALREADY_APPLIED');
    if (bind(doc,row.target) !== node || bind(doc,row.related) !== related || bind(doc,grounds.trigger.target) !== trigger || !control(trigger) ||
        [...original].some(([name,value]) => node.getAttribute(name) !== value)) reject('GROUNDS_CHANGED');
    if ([...patchFor(doc,row,grounds)].some(([name,value]) => attrs.get(name) !== value)) reject('GROUNDS_CHANGED');
    const controller = new doc.defaultView.AbortController();
    active = {node,related,trigger,grounds,records:[],controller,row};
    SESSIONS.set(doc,active);
    try {
      for (const [name,value] of attrs) set(name,value);
      if (row.op === 'makeLiveRegion' && liveState(node) !== row.value) reject('INEFFECTIVE_LIVE_REGION');
      if (row.op === 'makeKeyboardOperable') installKeyboard(doc,node,controller);
      if (row.op === 'setExpanded' || row.op === 'setPressed') {
        const name = row.op === 'setExpanded' ? 'aria-expanded' : 'aria-pressed';
        if (valueFor(row.op,related,grounds.witness) !== node.getAttribute(name)) reject('EDIT_CHANGED_WITNESS');
        const sync = mutations => {
          // Our own ARIA reflection must not drive its source and loop.
          if (!mutations.some(record => record.target !== node || record.attributeName !== name) ||
              controller.signal.aborted || bind(doc,row.target) !== node || bind(doc,row.related) !== related) return;
          const next = valueFor(row.op,related,grounds.witness);
          if (node.getAttribute(name) !== next) set(name,next);
        };
        active.observer = new doc.defaultView.MutationObserver(sync);
        active.observer.observe(doc.documentElement,{subtree:true,childList:true,attributes:true});
      }
    } catch (error) { rollback(); throw error; }
  },rollback};
}

function retained(doc,row) {
  const node = bind(doc,row.target);
  if (row.property === 'presence') return Boolean(node) === row.after;
  if (!node) return false;
  switch (row.property) {
    case 'exposed': return visibility(node,false) === row.after;
    case 'visible': return node.checkVisibility({visibilityProperty:true,opacityProperty:true}) === row.after;
    case 'text': return clean([...node.childNodes].filter(child => child.nodeType === 3).map(text => text.data).join(node.childElementCount ? ' ' : '')) === row.after;
    case 'open': return (node.matches('dialog,details') ? node.open : node.matches(':popover-open') || null) === row.after;
    case 'expanded': case 'pressed': return node.getAttribute(`aria-${row.property}`) === row.after;
    case 'checked': return (node.getAttribute('aria-checked') ?? (node.matches('input[type="radio" i],input[type="checkbox" i]') ? node.checked : null)) === row.after;
    case 'selected': return (node.getAttribute('aria-selected') ?? (node.matches('select') ? node.selectedIndex : null)) === row.after;
    default: return true; // Other collector-only details are verified by exact deltas.
  }
}

/** Verify positive state after evaluator input, on the very node that was edited. */
export function checkGenericRepair(doc, grounds, { before:baseline, after } = {}) {
  const failed = reason => ({verified:false,taskRecovered:'n/a',verifiedPairs:[],reason});
  const session = SESSIONS.get(doc);
  const pair = grounds?.findings?.[0];
  if (!session || pair?.target !== session.row.target || pair.check !== session.grounds.findings[0].check ||
      bind(doc, session.row.target) !== session.node || bind(doc, session.row.related) !== session.related ||
      bind(doc,session.grounds.trigger.target) !== session.trigger) return failed('repair-not-applied-to-grounded-nodes');
  const selected = after === undefined ? session.records : Array.isArray(after) ? after : [after];
  const records = selected.map(row => session.records.find(receipt => receipt.generic.receipt === row?.generic?.receipt &&
    receipt.action === row.action && receipt.target === row.target)).filter(row => row?.generic.trusted);
  const { witness, trigger } = session.grounds;
  if (baseline !== undefined) {
    const baselineRows = Array.isArray(baseline) ? baseline : [baseline];
    const probe = activeFor(baselineRows.filter(Boolean),trigger.target,trigger.action)[0];
    if (!probe || probe.generic?.trusted === false) return failed('baseline-activation-mismatch');
    if (probe.generic) {
      const {before,after:fin} = probe.generic;
      const op = session.row.op;
      if (op === 'setExpanded' && !['visible','exposed'].some(property => {
          const delta = changeAt(probe,session.row.related,property);
          return delta?.before === witness.before && delta.after === witness.after;
        }) || op === 'makeLiveRegion' && fin.status && (before.status?.content !== witness.before || fin.status.content !== witness.after) ||
          op === 'setPressed' && typeof before.style === 'string' && (before.style !== witness.before || fin.style !== witness.after) ||
          op === 'makeKeyboardOperable' && witness.changes.every(expected => effects(probe).some(actual => sameDelta(expected,actual)))) {
        return failed('baseline-did-not-reproduce-grounded-observation');
      }
    }
  }
  const matched = action => activeFor(records,trigger.target,action);
  const success = () => ({verified:true,taskRecovered:'n/a',verifiedPairs:[{check:pair.check,target:pair.target}]});
  if (session.row.op === 'makeKeyboardOperable') {
    const matches = keys.some(key => matched(key).some(row => {
      const changes = effects(row);
      return changes.length === witness.changes.length &&
        witness.changes.every(expected => changes.some(actual => sameDelta(expected,actual)));
    }));
    return matches && control(session.node) && session.node.tabIndex >= 0 && witness.changes.every(row => retained(doc,row))
      ? success() : failed('keyboard-did-not-reproduce-pointer-effect');
  }
  const [record, second] = matched(trigger.action);
  if (!record) return failed('missing-trusted-activation-witness');
  const {before, after:fin} = record.generic;
  if (session.row.op === 'makeLiveRegion') {
    const current = statusWitness(session.node);
    const value = session.row.value;
    return !record.generic.liveChanged && before.status?.content === witness.before && fin.status?.content === witness.after &&
      before.status.effective === value && fin.status.effective === value && fin.status.exposedText &&
      current.effective === value && current.content === witness.after && current.exposedText
      ? success() : failed('no-exposed-update-in-pre-existing-effective-live-region');
  }
  if (session.row.op === 'setPressed') {
    if (!second || record.generic.receipt + 1 !== second.generic.receipt) return failed('missing-trusted-pressed-reversal');
    const baseline = String(witness.beforePressed), toggled = String(!witness.beforePressed);
    return before.style === witness.before && fin.style === witness.after && before.node.pressed === baseline && fin.node.pressed === toggled &&
      second.generic.before.style === witness.after && second.generic.after.style === witness.before &&
      second.generic.before.node.pressed === toggled && second.generic.after.node.pressed === baseline &&
      session.node.getAttribute('aria-pressed') === baseline && computed(session.related)?.[witness.property] === witness.before
      ? success() : failed('pressed-state-did-not-mirror-computed-reversal');
  }
  return before.related.visible === witness.before && fin.related.visible === witness.after &&
      before.node.expanded === String(witness.before) && fin.node.expanded === String(witness.after) &&
      session.node.getAttribute('aria-expanded') === String(witness.after) && visibility(session.related) === witness.after
    ? success() : failed('expanded-state-did-not-mirror-panel-transition');
}
