import {computeAccessibleName,computeAccessibleDescription,getRole} from './dom-accessibility.js';

const NATIVE_BUTTON = 'button,input[type="button" i],input[type="submit" i],input[type="reset" i],input[type="image" i]';
const BUTTONS = `${NATIVE_BUTTON},[role~="button"]`;
const LINKS = 'a[href],area[href],[role~="link"]';
const FIELDS = 'input:not([type="hidden" i]),select,textarea,[role~="textbox"],[role~="searchbox"],[role~="combobox"],[role~="listbox"],[role~="checkbox"],[role~="radio"],[role~="switch"],[role~="slider"],[role~="spinbutton"]';
const DIALOGS = 'dialog,[role~="dialog"],[role~="alertdialog"]';
const POPUP_WIDGETS = '[popover],[role~="menu"],[role~="listbox"]';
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
    if (element.matches(`${BUTTONS},${LINKS}`)) {
      if (!/[\p{L}\p{N}]/u.test(name)) findings.push(finding('control-name',target,state));
      else if (/^(?:button|link|menu|click here|more)$/i.test(name)) findings.push(finding('meaningless-name',target,state));
    }
    if (visibleDialog(element) && !normalize(state.name)) findings.push(finding('dialog-name',target,state));
  }
  return {findings,axe,elements,focus:doc.activeElement?.id || null};
}

const TAB_ACTIONS = 'span[tabindex],div[tabindex]';
const ACTION_CANDIDATES = `${BUTTONS},${TAB_ACTIONS},details > summary`;
const CONTROL_TEXT = `${BUTTONS},details > summary,${FIELDS},${LINKS},label,[contenteditable],[role~="tab"],[role~="menuitem"],[role~="option"]`;
const rendered = element => Boolean(element?.isConnected && element.checkVisibility({visibilityProperty:true,opacityProperty:true}));
const OMIT = 'head,script,style,template,link,meta';

const hasTabStop = node => node.matches(TAB_ACTIONS) && /^[+-]?\d+$/.test(node.getAttribute('tabindex').trim()) && node.tabIndex >= 0;
const buttonLike = node => node.matches(NATIVE_BUTTON) || (node.matches('[role~="button"]') && roleOf(node) === 'button') || hasTabStop(node);
function insideControl(node) {
  if (node.closest(CONTROL_TEXT)) return true;
  for (let parent = node.closest(TAB_ACTIONS); parent; parent = parent.parentElement?.closest(TAB_ACTIONS)) {
    if (hasTabStop(parent)) return true;
  }
  return false;
}

export function actionTargets(doc) {
  return [...doc.querySelectorAll(ACTION_CANDIDATES)]
    .filter(element => rendered(element) && enabled(element) &&
      (buttonLike(element) ||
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
  return [...element.classList].some(token => /^(?:is-)?(?:on|pressed|active|selected|toggled)$|--(?:on|pressed|active|selected|toggled)$/i.test(token));
}

function measure(element) {
  return {
    exposed:exposed(element), visible:rendered(element), expanded:attr(element,'expanded'),
    pressed:attr(element,'pressed'), invalid:attr(element,'invalid'), checked:attr(element,'checked') ??
      (element.matches('input[type="radio" i],input[type="checkbox" i]') ? element.checked : null),
    selected:attr(element,'selected') ?? (element.matches('select') ? element.selectedIndex : null),
    pressedSignal: buttonLike(element) ? pressedSignal(element) : null,
    open: element.matches('dialog,details') ? element.open : element.matches(':popover-open') || null,
    blocked: isField(element) ? !enabled(element) : null,
    live:liveOf(element),
    content: normalize(element.textContent),
    text: element.childElementCount ? normalize([...element.childNodes].filter(n => n.nodeType === 3).map(n => n.data).join(' ')) : normalize(element.textContent),
  };
}

function readPage(doc) {
  return new Map([doc.body,...doc.querySelectorAll('body *')].filter(node => !node.closest(OMIT))
    .map(node => [node, { ...measure(node), target:selectorFor(node), neighbors:[node.previousElementSibling,node.nextElementSibling] }]));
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
      if (key === 'target' || key === 'content' || key === 'neighbors' || a[key] === b[key]) continue;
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

const surfaced = state => Boolean(state?.visible && state.exposed);
const inSubtree = (node, roots) => [...roots].some(root => root.contains(node));

function disclosureChanges(action, originalControls, before, after, excluded, formInteraction) {
  if (!buttonLike(action) || action.hasAttribute('popovertarget')) return [];
  const controls = new Set([...originalControls,...idReferences(action.ownerDocument,attr(action,'controls'))]);
  function changed(node) {
    return !node.contains(action) && !action.contains(node) && !node.matches(DIALOGS) && !inSubtree(node,excluded) &&
      !statusSemantics(node) && surfaced(before.get(node)) !== surfaced(after.get(node));
  }
  const linked = [...controls].filter(changed);
  if (linked.length || formInteraction) return linked;
  // An implicit disclosure needs a structural relationship and panel-like content.
  // IDs and labels do not enter the inference. Bare messages are handled as status.
  for (const scope of [action,action.parentElement]) {
    if (!scope || scope.matches('body,html')) continue;
    const nearby = new Set();
    for (const peer of [...(before.get(scope)?.neighbors ?? []),
      scope.previousElementSibling, scope.nextElementSibling]) {
      if (peer) nearby.add(peer);
    }
    const panels = [...nearby].filter(node => changed(node) && !node.matches(OMIT) &&
      (node.matches('section,article,aside,ul,ol,table,fieldset,nav,[role~="region"],[role~="group"]') ||
       (node.matches('div') && !buttonLike(node) && (node.childElementCount > 0 ||
        (!!before.get(node)?.text && before.get(node)?.text === after.get(node)?.text)))));
    if (panels.length === 1) return panels;
  }
  return [];
}

const INVERSES = ['on off','show hide','expand collapse','open close','enable disable','play pause','mute unmute',
  'add remove','start stop','lock unlock','follow unfollow','subscribe unsubscribe','like unlike','pin unpin',
  'select deselect','check uncheck','save unsave','favorite unfavorite','mark unmark'].map(pair => pair.split(' '));

function reversibleLabel(before, after) {
  const a = normalize(before).toLowerCase(), b = normalize(after).toLowerCase();
  if (!a || !b || a === b) return false;
  const x = a.split(' ')[0], y = b.split(' ')[0];
  return (a.slice(x.length) === b.slice(y.length) && INVERSES.some(pair => pair.includes(x) && pair.includes(y))) ||
    (a.endsWith(' on') && a.slice(0,-3) + ' off' === b) || (b.endsWith(' on') && b.slice(0,-3) + ' off' === a);
}

function outsideChange(action, before, after) {
  for (const node of new Set([...before.keys(),...after.keys()])) {
    if (action.contains(node)) continue;
    const a = before.get(node), b = after.get(node);
    if (!a?.visible && !b?.visible) continue;
    if (surfaced(a) !== surfaced(b) || ['text','open','checked','selected','pressedSignal','expanded','invalid','blocked']
      .some(key => a?.[key] !== b?.[key])) return true;
  }
  return false;
}

function buttonFindings(action, target, changedControls, before, after, {formInteraction,dialogOpened,actionBefore}) {
  const prior = before.get(action), next = after.get(action);
  if (!prior || !next || !buttonLike(action)) return [];
  const findings = [];
  if (changedControls.length) {
    const directions = new Set(changedControls.map(node => surfaced(after.get(node))));
    if (directions.size === 1) {
      const expected = String([...directions][0]);
      if (next.expanded !== expected) findings.push(finding('expanded-state', target, {
        before:prior.expanded, after:next.expanded, controls:changedControls.map(node => ({
          target:selectorFor(node) ?? before.get(node)?.target, before:surfaced(before.get(node)), after:surfaced(after.get(node)),
        })),
      }));
    }
  }
  // Infer a local toggle only from a changed self-state marker or known inverse
  // labels for the same object. A one-shot caption (Save → Saved) isn't evidence.
  // Don't mistake active filters, disclosures, navigation or submitters for toggles.
  const visual = prior.pressedSignal !== next.pressedSignal;
  const stale = !/^(?:true|false|mixed)$/.test(next.pressed ?? '') || next.pressed === prior.pressed;
  if (!changedControls.length && !formInteraction && !dialogOpened && next.expanded === null && next.checked === null && next.selected === null &&
      !action.hasAttribute('aria-current') && !action.hasAttribute('aria-haspopup') && !action.hasAttribute('popovertarget') &&
      (visual ? next.pressed !== String(next.pressedSignal) : stale && (reversibleLabel(prior.content,next.content) ||
        reversibleLabel(actionBefore.name,computeAccessibleName(action)))) && !outsideChange(action,before,after)) {
    findings.push(finding('pressed-state',target, {before:prior.pressed,after:next.pressed,
      ...(visual ? {visualBefore:prior.pressedSignal,visualAfter:next.pressedSignal} : {textBefore:prior.content,textAfter:next.content})}));
  }
  return findings;
}

function hasHint(element, pattern) {
  const words = `${element.id} ${element.getAttribute('class') ?? ''}`.replace(/([a-z])([A-Z])/g, '$1 $2');
  return words.toLowerCase().split(/[^a-z]+/).some(word => pattern.test(word));
}

function statusSemantics(element) {
  return element.matches('[aria-live],output,[data-status],[data-feedback],[data-notification]') ||
    ['status','alert','log'].includes(roleOf(element));
}

function statusCandidate(element) {
  return statusSemantics(element) ||
    (!element.matches(`${CONTROL_TEXT},${DIALOGS}`) &&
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

function statusFindings(before, after, excluded, hasMutation) {
  const eligible = [...after.keys()].filter(node => !insideControl(node) && !inSubtree(node,excluded));
  const candidates = eligible.filter(node => {
    if (!statusCandidate(node)) return false;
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
  if (hasMutation) for (const node of eligible) {
    const prior = before.get(node), next = after.get(node);
    if (!surfaced(next) || !next.text || (surfaced(prior) && prior.text === next.text) ||
        candidates.some(region => region.contains(node))) continue;
    const live = liveContext(node,before,after);
    if (!live?.effective) findings.push(finding('status-live',next.target,
      {before:prior?.text ?? '',after:next.text,visible:true,live}));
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

function sequentialStop(node) {
  return (node.tabIndex >= 0 ||
    (!node.hasAttribute('tabindex') && node.isContentEditable && !node.parentElement?.isContentEditable)) &&
    (!node.matches('summary') || node.parentElement?.querySelector(':scope > summary') === node);
}

function tabbable(node) {
  return sequentialStop(node) && rendered(node) && enabled(node);
}

function blocksViewport(element) {
  const doc = element.ownerDocument;
  const {clientWidth:width,clientHeight:height} = doc.documentElement;
  const {left,right,top,bottom} = element.getBoundingClientRect();
  // Sample inset corners to admit inset overlays but not anchored panels or
  // viewport-sized wrappers that let pointer input reach the page underneath.
  const x = width * 0.15, y = height * 0.15;
  return width > 0 && height > 0 && left <= x && right >= width-x && top <= y && bottom >= height-y &&
    [x,width-x].every(px => [y,height-y].every(py => element.contains(doc.elementFromPoint(px,py))));
}

function backgroundFocus(element, before) {
  let suppressed = false;
  for (const node of element.ownerDocument.querySelectorAll('body *')) {
    if (!sequentialStop(node) || node.matches(':disabled') || element.contains(node) || !rendered(node)) continue;
    if (!node.closest('[inert]')) return {available:true,suppressed:false};
    if (!before || before.get(node)?.exposed) suppressed = true;
  }
  return {available:false,suppressed};
}

function inferredModal(element, before) {
  // Placement and focusable content alone also describe ordinary popups. Require
  // independent evidence of a blocking layer; an opener's hint is not a veto or proof.
  if (!element.childElementCount || element.matches(`html,body,${CONTROL_TEXT}`) ||
      element.closest(`${DIALOGS},${POPUP_WIDGETS}`) || element.querySelector(DIALOGS) || masked(element) || !rendered(element) ||
      !/^(?:fixed|absolute)$/.test(element.ownerDocument.defaultView.getComputedStyle(element).position)) return false;
  const focusable = [...element.querySelectorAll('*')].filter(node => tabbable(node) ||
    (node.matches('[tabindex]') && /^[+-]?\d+$/.test(node.getAttribute('tabindex').trim()) && rendered(node) && enabled(node)));
  if (!focusable.length) return false;
  const pointerBlocked = blocksViewport(element);
  // A nested popup plus a dismiss control is not enough to infer a modal.
  const background = backgroundFocus(element,before);
  if (pointerBlocked && focusable.some(node => !node.closest(POPUP_WIDGETS))) {
    const nestedPopup = element.querySelector(POPUP_WIDGETS);
    const hasSeparateHeading = [...element.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')]
      .some(node => !node.closest(POPUP_WIDGETS) && rendered(node) && !masked(node) && normalize(node.textContent));
    if (!nestedPopup || !background.available || hasSeparateHeading) return true;
  }
  return !background.available && (pointerBlocked || background.suppressed);
}

function dialogTargets(element) {
  const candidates = [...element.querySelectorAll('*')];
  const stops = candidates.filter(tabbable);
  const tabStops = stops.filter(node => {
    if (!node.matches('input[type="radio" i]') || !node.name) return true;
    const group = stops.filter(peer => peer.matches('input[type="radio" i]') &&
      peer.name === node.name && peer.form === node.form);
    return node === (group.find(peer => peer.checked) ?? group[0]);
  }).sort((a,b) => (a.tabIndex > 0 ? a.tabIndex : Infinity) - (b.tabIndex > 0 ? b.tabIndex : Infinity));
  const closeControls = candidates.filter(node => (buttonLike(node) || node.matches(LINKS)) && rendered(node) && enabled(node) &&
    ((node.form && ['submit','image'].includes(node.type) &&
      (node.getAttribute('formmethod') ?? node.form.getAttribute('method'))?.toLowerCase() === 'dialog') ||
      ['close','request-close'].includes(node.getAttribute('command')) ||
      node.matches('[data-dismiss="modal"],[data-bs-dismiss="modal"],[data-dialog-close]') ||
      /^(?:close|cancel|dismiss)(?:\s|$)|^[×✕✖✗]$/i.test(normalize(computeAccessibleName(node) || node.textContent))));
  return { target:selectorFor(element), tabStops:tabStops.map(selectorFor), closeControls:closeControls.map(selectorFor) };
}

export function getDialogState(doc, selector) {
  const element = doc.querySelector(selector);
  return element && (visibleDialog(element) || inferredModal(element)) ? dialogTargets(element) : null;
}

function dialogFindings(doc, action, before, after, hasMutation) {
  const opened = [...doc.querySelectorAll(DIALOGS)].filter(node => visibleDialog(node) &&
    (!before.get(node)?.visible || (node.localName === 'dialog' && !before.get(node)?.open)));
  const positioned = hasMutation ? [...after].filter(([node,state]) => state.visible && !before.get(node)?.visible &&
    inferredModal(node,before)).map(([node]) => node) : [];
  const inferred = positioned.filter(node => !positioned.some(parent => parent !== node && parent.contains(node)));
  opened.push(...inferred);
  const findings = [];
  for (const node of opened) {
    const state = semantic(node);
    const target = selectorFor(node);
    const observation = {...state,action,focus:activeSelector(doc),...(inferred.includes(node) ? {inferred:true} : {})};
    if (!normalize(state.name)) findings.push(finding('dialog-name',target,observation));
    if ((modalDialog(node) || inferred.includes(node)) && !node.contains(doc.activeElement)) {
      findings.push(finding('dialog-entry',target,observation));
    }
  }
  const modals = opened.filter(modalDialog).reverse();
  const dialog = modals.find(node => node.contains(doc.activeElement)) ?? modals[0] ?? inferred.at(-1);
  return {findings,opened,openedDialog:selectorFor(dialog ?? opened.at(-1)),dialog:dialog ? dialogTargets(dialog) : null};
}

function isField(node) {
  return node.matches(FIELDS) && !node.matches(BUTTONS);
}

function fieldState(node) {
  const style = node.ownerDocument.defaultView.getComputedStyle(node);
  return {...semantic(node),required:Boolean(node.required || /^true$/i.test(attr(node,'required') ?? '')),
    nativeValid:node.willValidate && node.validity ? node.validity.valid : null,
    describedBy:attr(node,'describedby'),errorMessage:attr(node,'errormessage'),
    visualInvalid:node.matches('[data-invalid]:not([data-invalid="false" i]),[data-error]:not([data-error="false" i])') ||
      /(?:^|[\s_-])(?:invalid|error)(?:$|[\s_-])/i.test(node.getAttribute('class') ?? '') ||
      (style.borderTopWidth !== '0px' && redColor(style.borderTopColor)) ||
      (style.outlineStyle !== 'none' && redColor(style.outlineColor))};
}

const markedInvalid = value => /^(?:true|grammar|spelling)$/i.test(value ?? '');

function redColor(color) {
  const [r,g,b,alpha=1] = color.startsWith('rgb') ? (color.match(/[\d.]+/g) ?? []).map(Number) : [];
  return alpha > 0 && r >= 80 && r - g >= 45 && r - b >= 45;
}

function nearbyFields(node, form, fields) {
  for (let scope = node; scope && scope !== form; scope = scope.parentElement) {
    const direct = fields.filter(row => [scope.previousElementSibling,scope.nextElementSibling]
      .some(peer => peer?.contains(row.node)));
    if (direct.length === 1) return direct;
    if (scope.parentElement !== form) {
      const wrapped = fields.filter(row => scope.parentElement?.contains(row.node));
      if (wrapped.length) return wrapped.length === 1 ? wrapped : [];
    }
  }
  return [];
}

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
  const signalled = available.filter(row => markedInvalid(row.after.invalid) || row.after.visualInvalid ||
    (row.after.nativeValid === false && row.before?.nativeValid !== true) ||
    invalid.some(event => event.target === row.node));
  const relations = new Map(available.map(row => [row, {
    described:idReferences(doc,row.after.describedBy), error:idReferences(doc,row.after.errorMessage),
  }]));
  const messages = new Map(available.map(row => [row, []]));
  const summaries = [];
  for (const [node, state] of after) {
    const prior = before.get(node);
    if (!state.content || !state.visible || (prior?.visible && prior.content === state.content) || insideControl(node)) continue;
    const linked = available.filter(row => {
      const {described,error} = relations.get(row);
      return error.includes(node) || (signalled.includes(row) && described.includes(node));
    });
    const errorHint = node.hasAttribute('data-error') || hasHint(node,/^(?:error|errors|invalid|violations)$/);
    const formAlert = roleOf(node) === 'alert' && signalled.length > 0;
    const nearby = form.contains(node) ? nearbyFields(node,form,available) : [];
    const localInvalid = nearby.some(row => signalled.includes(row));
    // Colour alone is not an error signal; pair it with a nearby invalid field.
    const styled = localInvalid && Boolean(state.text) && redColor(doc.defaultView.getComputedStyle(node).color);
    if (!linked.length && (!form.contains(node) || node.querySelector(FIELDS) ||
        (!formAlert && !(errorHint && signalled.length) && !styled &&
          !(localInvalid && !prior?.visible && state.text && !statusCandidate(node))))) continue;
    let owners = linked.length ? linked : nearby.filter(row => signalled.includes(row));
    if (!owners.length && signalled.length === 1) owners = signalled;
    if (!owners.length && available.length === 1) owners = available;
    for (const row of owners) messages.get(row).push(node);
    if (!owners.length || node.querySelector('a[href]') || hasHint(node,/^(?:summary|summaries)$/)) summaries.push(node);
    excluded.add(node);
  }
  const failed = available.filter(row => messages.get(row).length ||
    (markedInvalid(row.after.invalid) && row.before?.invalid !== row.after.invalid) ||
    (row.after.visualInvalid && !row.before?.visualInvalid) ||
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
  const customButton = !action.matches(NATIVE_BUTTON) && buttonLike(action);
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
    const formInteraction = submitEvents.length > 0 || invalidEvents.length > 0 ||
      (action.form && ['submit','image','reset'].includes(action.type));
    const dialogState = dialogFindings(doc,target,before,after,records.length > 0);
    const excluded = new Set([...dialogState.opened,...(formState?.excluded ?? [])]);
    for (const [node,state] of after) {
      if (state.open && !before.get(node)?.open && node.matches('details,[popover]')) excluded.add(node);
    }
    const panels = changes.length ? disclosureChanges(action,originalControls,before,after,excluded,formInteraction) : [];
    for (const panel of panels) excluded.add(panel);
    const findings = [...buttonFindings(action,target,panels,before,after,
      {formInteraction,dialogOpened:dialogState.opened.length > 0,actionBefore}), ...dialogState.findings,
      ...(formState?.findings ?? []), ...statusFindings(before,after,excluded,records.length > 0)];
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
