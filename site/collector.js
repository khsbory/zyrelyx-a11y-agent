import {computeAccessibleName,computeAccessibleDescription,getRole} from './dom-accessibility.js';

const NATIVE_BUTTON = 'button,input[type="button" i],input[type="submit" i],input[type="reset" i],input[type="image" i]';
const BUTTONS = `${NATIVE_BUTTON},[role~="button"]`;
const LINKS = 'a[href],area[href],[role~="link"]';
const FIELDS = 'input:not([type="hidden" i]),select,textarea,[role~="textbox"],[role~="searchbox"],[role~="combobox"],[role~="listbox"],[role~="checkbox"],[role~="radio"],[role~="switch"],[role~="slider"],[role~="spinbutton"]';
const DIALOGS = 'dialog,[role~="dialog"],[role~="alertdialog"]';
const normalize = text => text?.replace(/\s+/g, ' ').trim() ?? '';
const roleOf = element => getRole(element);
const attr = (element, name) => element.getAttribute(`aria-${name}`);
const shown = element => Boolean(element?.isConnected && element.checkVisibility({visibilityProperty:true}));
const masked = element => Boolean(element.closest('[aria-hidden="true" i],[inert]'));
const enabled = element => !element.matches(':disabled') && !element.closest('[aria-disabled="true" i],[inert]');
const liveOf = element => attr(element, 'live') ?? ({status:'polite',alert:'assertive',log:'polite'}[roleOf(element)] ?? null);

function selectorFor(element) {
  if (element?.nodeType !== 1 || !element.isConnected) return null;
  const {ownerDocument: doc} = element;
  const path = [];
  for (let node = element; node; node = node.parentElement) {
    if (node.id) {
      const id = `#${doc.defaultView.CSS.escape(node.id)}`;
      if (doc.querySelectorAll(id).length === 1) return [id, ...path].join(' > ');
    }
    const tag = doc.defaultView.CSS.escape(node.localName);
    let index = 1;
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.localName === node.localName) index++;
    }
    path.unshift(node.parentElement ? `${tag}:nth-of-type(${index})` : tag);
  }
  return path.join(' > ');
}

export function semantic(element) {
  if (!element) return null;
  return {name:computeAccessibleName(element),description:computeAccessibleDescription(element),role:roleOf(element),
    visible:shown(element),text:element.textContent.trim(),expanded:attr(element,'expanded'),pressed:attr(element,'pressed'),
    invalid:attr(element,'invalid'),live:liveOf(element)};
}
export function finding(check,target,observed) { return {check,target,observed}; }
export async function snapshotFixture(doc) {
  const win = doc.defaultView;
  if (!win.axe) await new Promise((resolve,reject) => {
    const script=doc.createElement('script'); script.src='../axe.min.js';
    script.onload=resolve; script.onerror=()=>reject(new Error('AXE_LOAD_FAILED')); doc.head.append(script);
  });
  const {violations}=await win.axe.run(doc);
  const axe=violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}));
  const elements = Object.create(null);
  const findings = [];
  for (const element of doc.querySelectorAll(`[id],${FIELDS},${BUTTONS},${LINKS},${DIALOGS}`)) {
    const target = selectorFor(element);
    const state = elements[target] = semantic(element);
    if (!state.visible || masked(element)) continue;
    if (isField(element) && !normalize(state.name)) {
      findings.push(finding('field-name',target,state));
    }
    const name=normalize(state.name);
    if (element.matches(`${BUTTONS},${LINKS}`) && (!/[\p{L}\p{N}]/u.test(name) || /^(?:button|link|menu|click here|more)$/i.test(name))) {
      findings.push(finding('meaningless-name',target,state));
    }
    if (visibleDialog(element) && !normalize(state.name)) findings.push(finding('dialog-name',target,state));
  }
  return {findings,axe,elements,focus:doc.activeElement?.id || null};
}

const ACTION_CANDIDATES = `${BUTTONS},details > summary`;
const rendered = element => Boolean(element?.isConnected && element.checkVisibility({visibilityProperty:true,opacityProperty:true}));
const OMIT = 'head,script,style,template,link,meta';

export function actionTargets(doc) {
  return [...doc.querySelectorAll(ACTION_CANDIDATES)]
    .filter(element => rendered(element) && enabled(element) &&
      (element.matches(NATIVE_BUTTON) || roleOf(element) === 'button' ||
        (element.localName === 'summary' && element.parentElement?.querySelector(':scope > summary') === element)))
    .map(selectorFor);
}

export function activeSelector(doc) {
  const element = doc.activeElement;
  return element && element !== doc.body && element !== doc.documentElement ? selectorFor(element) : null;
}

function idReferences(doc, ids) {
  return normalize(ids).split(' ').filter(Boolean).map(id => doc.getElementById(id)).filter(Boolean);
}

function exposed(element) {
  return shown(element) && !masked(element) &&
    (!element.matches('dialog') || element.hasAttribute('open'));
}

function pressedSignal(element) {
  for (const value of [element.getAttribute('data-pressed'), element.getAttribute('data-state')]) {
    if (/^(true|on|pressed)$/i.test(value ?? '')) return true;
    if (/^(false|off|unpressed)$/i.test(value ?? '')) return false;
  }
  return ['pressed','is-pressed','active','is-active','selected','is-selected'].some(token => element.classList.contains(token));
}

function measure(element) {
  return {
    exposed:exposed(element), visible:rendered(element), expanded:attr(element,'expanded'),
    pressed:attr(element,'pressed'), invalid:attr(element,'invalid'), checked:attr(element,'checked') ??
      (element.matches('input[type="radio" i],input[type="checkbox" i]') ? element.checked : null),
    selected:attr(element,'selected') ?? (element.matches('select') ? element.selectedIndex : null),
    pressedSignal: element.matches(BUTTONS) ? pressedSignal(element) : null,
    open: element.matches('dialog,details') ? element.open : element.matches(':popover-open') || null,
    blocked: isField(element) ? !enabled(element) : null,
    live:liveOf(element),
    content: normalize(element.textContent),
    text: element.childElementCount ? normalize([...element.childNodes].filter(n => n.nodeType === 3).map(n => n.data).join(' ')) : normalize(element.textContent),
  };
}

function readPage(doc) {
  return new Map([doc.body,...doc.querySelectorAll('body *')].filter(node => !node.closest(OMIT))
    .map(node => [node, { ...measure(node), target:selectorFor(node) }]));
}

function diffs(before, after) {
  const changes = [];
  for (const node of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(node), b = after.get(node);
    if (!a || !b) {
      const state = a ?? b;
      if (state.visible || state.exposed) changes.push({ target:state.target, property:'presence', before:!!a, after:!!b });
      continue;
    }
    for (const key of Object.keys(a)) {
      if (key === 'target' || key === 'content' || a[key] === b[key]) continue;
      if (a.visible || a.exposed || b.visible || b.exposed) {
        changes.push({ target:b.target, property:key, before:a[key], after:b[key] });
      }
    }
  }
  return changes;
}

function describeMutations(records, before) {
  return records.map(record => {
    const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
    const target = selectorFor(element) ?? before.get(element)?.target ?? null;
    return {
      type:record.type, target, attribute:record.attributeName,
      added:[...record.addedNodes].filter(node => node.nodeType === 1).map(selectorFor).filter(Boolean),
      removed:[...record.removedNodes].filter(node => node.nodeType === 1).map(node => before.get(node)?.target).filter(Boolean),
    };
  });
}

function buttonFindings(action, target, originalControls, before, after, hasActivationEffect) {
  const prior = before.get(action), next = after.get(action);
  if (!prior || !next || !action.matches(BUTTONS)) return [];
  const findings = [];
  const controls = new Set([...originalControls,...idReferences(action.ownerDocument,attr(action,'controls'))]);
  const changedControls = [...controls].filter(node => !node.matches(DIALOGS) && !statusCandidate(node) &&
    Boolean(before.get(node)?.exposed) !== Boolean(after.get(node)?.exposed));
  if (hasActivationEffect && changedControls.length && !action.hasAttribute('popovertarget')) {
    const directions = new Set(changedControls.map(node => Boolean(after.get(node)?.exposed)));
    if (directions.size === 1) {
      const expected = String([...directions][0]);
      if (next.expanded !== expected) findings.push(finding('expanded-state', target, {
        before:prior.expanded, after:next.expanded, controls:changedControls.map(node => ({
          target:selectorFor(node) ?? before.get(node)?.target, before:before.get(node)?.exposed ?? false, after:after.get(node)?.exposed ?? false,
        })),
      }));
    }
  }
  // A changed visual toggle indicator is independent evidence. An unchanging label or
  // aria-pressed alone cannot tell us whether activation should toggle a button.
  if (prior.pressedSignal !== next.pressedSignal && next.pressed !== String(next.pressedSignal) &&
      !changedControls.length && next.expanded === null && next.checked === null && next.selected === null &&
      !action.hasAttribute('aria-current') && !action.hasAttribute('aria-haspopup')) {
    findings.push(finding('pressed-state',target, {before:prior.pressed,after:next.pressed,
      visualBefore:prior.pressedSignal,visualAfter:next.pressedSignal}));
  }
  return findings;
}

function hasHint(element, pattern) {
  const words = `${element.id} ${element.getAttribute('class') ?? ''}`.replace(/([a-z])([A-Z])/g, '$1 $2');
  return words.toLowerCase().split(/[^a-z]+/).some(word => pattern.test(word));
}

function statusCandidate(element) {
  return element.matches('[aria-live],output,[data-status],[data-feedback],[data-notification]') ||
    ['status','alert','log'].includes(roleOf(element)) ||
    (!element.matches(`${BUTTONS},${FIELDS},${DIALOGS},a[href],label`) &&
      hasHint(element, /^(status|feedback|notification|notice|toast|message|announcement)$/));
}

function exposedMessage(element, after) {
  return after.get(element)?.exposed && [element, ...element.querySelectorAll('*')].some(node => {
    const state = after.get(node);
    return state?.exposed && Boolean(state.text);
  });
}

function liveContext(element, before, after) {
  for (let node = element; node; node = node.parentElement) {
    const policy = liveOf(node);
    if (policy === null) continue;
    const exposedNow = after.get(node)?.exposed ?? exposed(node);
    const previous = before.get(node);
    const ready = previous?.exposed && /^(?:polite|assertive)$/i.test(previous.live ?? '');
    const busy = element.closest('[aria-busy="true" i]');
    const relevant = normalize(attr(node,'relevant')).split(' ');
    return { target:selectorFor(node), policy, ready:Boolean(ready), effective:exposedNow &&
      /^(?:polite|assertive)$/i.test(policy) && !busy &&
      !(relevant.length === 1 && relevant[0] === 'removals') &&
      (Boolean(ready) || roleOf(node) === 'alert') };
  }
  return null;
}

function statusFindings(before, after, excluded = new Set()) {
  const candidates = [...after.keys()].filter(node => {
    if (excluded.has(node) || !statusCandidate(node)) return false;
    const prior = before.get(node), next = after.get(node);
    return !!next.content && (prior?.content !== next.content || (!prior?.exposed && next.exposed));
  });
  const findings = [];
  for (const node of candidates) {
    const prior = before.get(node), next = after.get(node);
    const visible = exposedMessage(node, after);
    const live = liveContext(node,before,after);
    // Keep the innermost announcement's own policy when a nested region overrides its ancestor.
    if (candidates.some(parent => parent !== node && parent.contains(node) &&
        after.get(parent).content === next.content && exposedMessage(parent,after) === visible &&
        liveContext(parent,before,after)?.target === live?.target)) continue;
    const observed = {before:prior?.content ?? '',after:next.content,visible:Boolean(visible),live};
    if (!visible) findings.push(finding('status-hidden',next.target,observed));
    else if (!live?.effective) findings.push(finding('status-live',next.target,observed));
  }
  return findings;
}

function visibleDialog(element) {
  return element.matches(DIALOGS) && ['dialog','alertdialog'].includes(roleOf(element)) && rendered(element) &&
    (element.localName !== 'dialog' || element.open);
}

function modalDialog(element) {
  return element.matches(':modal') || /^true$/i.test(attr(element,'modal') ?? '') || roleOf(element) === 'alertdialog';
}

function dialogTargets(element) {
  const candidates = [...element.querySelectorAll('*')];
  const stops = candidates.filter(node => rendered(node) && enabled(node) &&
    (node.tabIndex >= 0 || (!node.hasAttribute('tabindex') && node.isContentEditable && !node.parentElement?.isContentEditable)) &&
    (!node.matches('summary') || node.parentElement?.querySelector(':scope > summary') === node));
  const tabStops = stops.filter(node => {
    if (!node.matches('input[type="radio" i]') || !node.name) return true;
    const group = stops.filter(peer => peer.matches('input[type="radio" i]') &&
      peer.name === node.name && peer.form === node.form);
    return node === (group.find(peer => peer.checked) ?? group[0]);
  }).sort((a,b) => (a.tabIndex > 0 ? a.tabIndex : Infinity) - (b.tabIndex > 0 ? b.tabIndex : Infinity));
  const closeControls = candidates.filter(node => node.matches(BUTTONS) && rendered(node) && enabled(node) &&
    ((node.form && ['submit','image'].includes(node.type) &&
      (node.getAttribute('formmethod') ?? node.form.getAttribute('method'))?.toLowerCase() === 'dialog') ||
      ['close','request-close'].includes(node.getAttribute('command')) ||
      node.matches('[data-dismiss="modal"],[data-bs-dismiss="modal"],[data-dialog-close]') ||
      /^(?:close|cancel|dismiss)(?:\s|$)/i.test(normalize(computeAccessibleName(node)))));
  return { target:selectorFor(element), tabStops:tabStops.map(selectorFor), closeControls:closeControls.map(selectorFor) };
}

export function getDialogState(doc, selector) {
  const element = doc.querySelector(selector);
  return element && visibleDialog(element) ? dialogTargets(element) : null;
}

function dialogFindings(doc, action, before) {
  const opened = [...doc.querySelectorAll(DIALOGS)].filter(node => visibleDialog(node) &&
    (!before.get(node)?.visible || (node.localName === 'dialog' && !before.get(node)?.open)));
  const findings = [];
  for (const node of opened) {
    const state = semantic(node);
    const target = selectorFor(node);
    const observation = {...state,action,focus:activeSelector(doc)};
    if (!normalize(state.name)) findings.push(finding('dialog-name',target,observation));
    if (modalDialog(node) && !node.contains(doc.activeElement)) {
      findings.push(finding('dialog-entry',target,observation));
    }
  }
  const modals = opened.filter(modalDialog).reverse();
  const dialog = modals.find(node => node.contains(doc.activeElement)) ?? modals[0];
  return {findings,openedDialog:selectorFor(dialog ?? opened.at(-1)),dialog:dialog ? dialogTargets(dialog) : null};
}

function isField(node) {
  return node.matches(FIELDS) && !node.matches(BUTTONS);
}

function fieldState(node) {
  return {...semantic(node),required:Boolean(node.required || /^true$/i.test(attr(node,'required') ?? '')),
    nativeValid:node.willValidate && node.validity ? node.validity.valid : null,
    describedBy:attr(node,'describedby'),errorMessage:attr(node,'errormessage')};
}

const markedInvalid = value => /^(?:true|grammar|spelling)$/i.test(value ?? '');

function formResult(doc, form, action, fieldsBefore, before, after, invalidEvents, submitEvents) {
  const fields = [...new Set([...form.elements, ...form.querySelectorAll(FIELDS)])]
    .filter(isField).map(node => ({node,target:selectorFor(node),name:node.getAttribute('name'),
      before:fieldsBefore.get(node) ?? null,after:fieldState(node)}));
  const invalid = invalidEvents.filter(e => e.target.form === form);
  const findings = [], excluded = new Set();
  const evidence = {target:selectorFor(form), fields:fields.map(({node,...rest}) => rest),
    invalidEvents:invalid.map(e => ({target:selectorFor(e.target),prevented:e.defaultPrevented})),
    submitEvents:submitEvents.filter(e => e.target === form).map(e => ({submitter:selectorFor(e.submitter),prevented:e.defaultPrevented}))};
  // When the browser handles constraint validation, a native popup need not be reflected
  // by custom ARIA or HTML error nodes. Retain the observation without scoring it here.
  if (invalid.some(e => !e.defaultPrevented)) return {findings,evidence,excluded};
  const available = fields.filter(row => row.after.visible && !masked(row.node) && enabled(row.node));
  const signalled = available.filter(row => markedInvalid(row.after.invalid) || row.after.nativeValid === false ||
    invalid.some(event => event.target === row.node));
  const relations = new Map(available.map(row => [row, {
    described:idReferences(doc,row.after.describedBy), error:idReferences(doc,row.after.errorMessage),
  }]));
  const messages = new Map(available.map(row => [row, []]));
  const summaries = [];
  for (const [node, state] of after) {
    const prior = before.get(node);
    if (!state.content || !exposedMessage(node,after) || (prior?.exposed && prior.content === state.content)) continue;
    const linked = available.filter(row => {
      const {described,error} = relations.get(row);
      return error.includes(node) || (signalled.includes(row) && described.includes(node));
    });
    const errorHint = node.hasAttribute('data-error') || hasHint(node,/^(?:error|errors|invalid|violations)$/);
    const formAlert = roleOf(node) === 'alert' && signalled.length > 0;
    if (!linked.length && (!form.contains(node) || (!errorHint && !formAlert) ||
        node.matches(`${FIELDS},${BUTTONS},label`) || node.querySelector(FIELDS))) continue;
    let owners = linked;
    if (!owners.length) {
      for (let parent = node.parentElement; parent && parent !== form; parent = parent.parentElement) {
        const nearby = available.filter(row => parent.contains(row.node));
        if (nearby.length === 1) owners = nearby;
        if (nearby.length) break;
      }
    }
    if (!owners.length && signalled.length === 1) owners = signalled;
    if (!owners.length && available.length === 1) owners = available;
    for (const row of owners) messages.get(row).push(node);
    if (!owners.length || node.querySelector('a[href]') || hasHint(node,/^(?:summary|summaries)$/)) summaries.push(node);
    excluded.add(node);
  }
  const failed = available.filter(row => messages.get(row).length ||
    (markedInvalid(row.after.invalid) && row.before?.invalid !== row.after.invalid) ||
    invalid.some(event => event.target === row.node));
  const focus = doc.activeElement;
  for (const row of failed) {
    const errors = messages.get(row);
    const {described,error} = relations.get(row);
    const observed = {action,form:evidence.target,field:row.target,before:row.before,after:row.after,
      errors:errors.map(node => ({target:selectorFor(node),text:after.get(node).content})),focus:activeSelector(doc)};
    if (!markedInvalid(row.after.invalid) && (row.after.nativeValid !== false || errors.length)) {
      findings.push(finding('invalid-state',row.target,observed));
    }
    const related = errors.some(node => error.includes(node) || described.includes(node) ||
      normalize(row.after.description).includes(after.get(node).content));
    if (errors.length && !related) findings.push(finding('error-description',row.target,observed));
    if (row === failed[0] && !failed.some(item => item.node === focus || item.node.contains(focus)) &&
        ![...summaries, ...failed.flatMap(item => messages.get(item))].some(node => node.contains(focus))) {
      findings.push(finding('error-focus',row.target,observed));
    }
  }
  return {findings,evidence,excluded};
}

export function beginProbe(doc, selector) {
  const action = doc.querySelector(selector);
  if (!action) throw new Error(`Action target not found: ${selector}`);
  const target = selectorFor(action);
  const before = readPage(doc);
  const focusBefore = activeSelector(doc);
  const actionBefore = semantic(action);
  const originalControls = idReferences(doc,attr(action,'controls'));
  const customButton = actionBefore.role === 'button' && !action.matches(NATIVE_BUTTON);
  const fieldsBefore = new Map([...before.keys()].filter(isField).map(node => [node,fieldState(node)]));
  const invalidEvents = [], submitEvents = [], focusTrace = [];
  const onInvalid = event => invalidEvents.push(event);
  const onSubmit = event => { if (event.target.matches?.('form')) submitEvents.push(event); };
  const onFocus = event => focusTrace.push(selectorFor(event.target));
  doc.addEventListener('invalid',onInvalid,true);
  doc.addEventListener('submit',onSubmit,true);
  doc.addEventListener('focusin',onFocus);
  const records = [];
  const observer = new doc.defaultView.MutationObserver(batch => records.push(...batch));
  observer.observe(doc.documentElement, {subtree:true,attributes:true,characterData:true,childList:true});
  let stopped = false;
  let result;
  function abort() {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    doc.removeEventListener('invalid',onInvalid,true);
    doc.removeEventListener('submit',onSubmit,true);
    doc.removeEventListener('focusin',onFocus);
  }
  return {abort, end() {
    if (result) return result;
    if (stopped) return {findings:[], evidence:{changed:false,aborted:true}, dialog:null};
    records.push(...observer.takeRecords());
    abort();
    const after = readPage(doc);
    const stateChanges = diffs(before, after);
    // Visibility-only deltas without markup changes may come from :hover or :focus.
    // Keep them in the receipt, but do not count them as activation effects.
    const changes = records.length ? stateChanges : stateChanges.filter(row =>
      row.property !== 'visible' && row.property !== 'exposed');
    const form = submitEvents.at(-1)?.target ?? invalidEvents.at(-1)?.target.form ?? action.form ?? action.closest('form');
    const formState = form ? formResult(doc,form,target,fieldsBefore,before,after,invalidEvents,submitEvents) : null;
    const dialogState = dialogFindings(doc,target,before);
    const findings = [...buttonFindings(action,target,originalControls,before,after,changes.length > 0), ...dialogState.findings,
      ...(formState?.findings ?? []), ...statusFindings(before,after,formState?.excluded)];
    const evidence = {target,customButton,changed:changes.length > 0,changes,stateChanges,form:formState?.evidence ?? null,
      focus:{before:focusBefore,after:activeSelector(doc),trace:focusTrace}, action:{before:actionBefore,after:semantic(action)},
      mutations:describeMutations(records,before)};
    // The driver may run axe after a non-modal dialog opens, without scoring a modal trap.
    return result = {findings,evidence,dialog:dialogState.dialog,openedDialog:dialogState.openedDialog};
  }};
}

export function compareActivation(pointerResult, keyboardResult, target) {
  const pointer = pointerResult?.evidence, keyboard = keyboardResult?.evidence;
  if (!pointer?.customButton || pointer.target !== target || !keyboard || keyboard.aborted || !pointer.changed) return null;
  if (keyboard.target !== target || !keyboard.customButton) return null;
  const mismatch = !keyboard.changed || pointer.changes.some(a => a.property !== 'text' && keyboard.changes.some(b =>
    a.target === b.target && a.property === b.property && a.before === b.before && a.after !== b.after));
  return mismatch ? finding('keyboard-toggle',target,{pointer:pointer.changes,keyboard:keyboard.changes}) : null;
}
