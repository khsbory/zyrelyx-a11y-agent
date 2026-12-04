// Closed repair recipes for two bundled development fixtures; not a detector.
import { computeAccessibleName, computeAccessibleDescription, getRole } from './dom-accessibility.js';

const sessions = new WeakMap();
const recipes = new Map([['form','form-name-validation'],['modal','modal-name-focus']]);
const formDiff = `--- Form before
+++ Form after
- Email address text is not associated with #email.
+ Associate the visible Email address label with #email (label for="email").
- Invalid submission shows an unlinked error and leaves focus on Send.
+ On invalid submission: show #email-error, set #email aria-describedby="email-error" and aria-invalid="true", then focus #email.
+ Clear the error and its ARIA attributes after correction. On valid submission, announce a local success status without sending data.`;
const modalDiff = `--- Dialog before
+++ Dialog after
- #preferences has no accessible name or focus management.
+ Name #preferences from the visible heading via aria-labelledby="dialog-title".
+ While open: make the background inert, set aria-modal="true", focus Edit settings, and wrap Tab and Shift+Tab within the dialog.
+ Escape or Close preferences hides the dialog, removes aria-modal and background inertness, and returns focus to Open preferences.`;
const text = node => node?.textContent.trim();
const shown = node => node?.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}) === true;
const same = (a,b) => a.length === b.length && a.every((value,i) => value === b[i]);
const leaves = (...nodes) => nodes.every(node => node && node.children.length === 0);
const focused = (doc,node) => doc.activeElement === node && doc.hasFocus();
const pair = (check,target) => ({check,target});
const nameIs = (node,label) => computeAccessibleName(node,{hidden:true}) === text(label) && !!text(label);

function fixture(doc,kind) {
  if (!recipes.has(kind) || !doc.location?.pathname.endsWith(`/fixtures/${kind}.html`) ||
      doc.body?.hasAttribute('data-control') || !doc.head.querySelector('script[defer][src="fixture.js"]') ||
      doc.title !== `FixProof ${kind} fixture`) return null;
  const one = selector => {
    const rows = doc.querySelectorAll(selector);
    return rows.length === 1 ? rows[0] : null;
  };
  const main = one('body > main');
  const h1 = one('main > h1');
  const h2 = one('main > h2');
  const ids = [...doc.querySelectorAll('[id]')].map(node => node.id);
  if (!main || !same([...doc.body.children],[main]) || !leaves(h1,h2) || text(h1) !== doc.title || ids.length !== new Set(ids).size) return null;
  if (kind === 'form') {
    const form = one('form#contact[novalidate]');
    const field = one('input#email[type="email"][required]');
    const error = one('p#email-error');
    const send = one('button#send');
    const label = form?.firstElementChild;
    const session = sessions.get(doc);
    const status = session?.kind === kind ? session.status : undefined;
    if (!form || !field || !error || !send || !label?.matches('span,label[for="email"]') || field.form !== form ||
        send.form !== form || send.type !== 'submit' || text(send) !== 'Send' || text(label) !== 'Email address' ||
        text(error) !== 'Enter a valid email address.' || text(h2) !== 'Contact form' || !leaves(label,error,send,...(status ? [status] : [])) ||
        !same([...main.children],[h1,h2,form]) || !same([...form.children],[label,field,error,send,...(status ? [status] : [])])) return null;
    return {form,field,error,send,label,status,target:'#email'};
  }
  const dialog = one('section#preferences[role="dialog"]');
  const title = one('h3#dialog-title');
  const opener = one('button#open-dialog');
  const first = one('button#first-dialog');
  const close = one('button#close-dialog');
  const outside = one('button#after-dialog');
  if (!dialog || !opener || !first || !close || !outside || text(h2) !== 'Dialog flow' || text(title) !== 'Preferences' ||
      text(opener) !== 'Open preferences' || text(first) !== 'Edit settings' || text(close) !== 'Close preferences' ||
      text(outside) !== 'Continue outside dialog' || !leaves(title,opener,first,close,outside) || !same([...main.children],[h1,h2,opener,dialog,outside]) ||
      !same([...dialog.children],[title,first,close])) return null;
  return {dialog,title,opener,first,close,outside,h1,h2,target:'#preferences'};
}

export function collectRepair(doc,kind) {
  const nodes = fixture(doc,kind);
  if (!nodes) return {findings:[],evidence:{supported:false},candidates:[]};
  const findings = [];
  const report = check => findings.push(pair(check,nodes.target));
  let state;
  if (kind === 'form') {
    const {field,label,error} = nodes;
    state = {hasExpectedName:nameIs(field,label),errorVisible:shown(error),
      invalidMarked:field.getAttribute('aria-invalid') === 'true',
      hasErrorDescription:computeAccessibleDescription(field) === text(error),focusOnField:doc.activeElement === field};
    if (!state.hasExpectedName) report('field-name');
    if (state.errorVisible && !field.validity.valid) {
      if (doc.activeElement === nodes.send) report('error-focus');
      if (!state.invalidMarked) report('invalid-state');
      if (!state.hasErrorDescription) report('error-description');
    }
  } else {
    const {dialog,title} = nodes;
    state = {hasExpectedName:nameIs(dialog,title),open:shown(dialog),focusInside:dialog.contains(doc.activeElement),
      modalClaimed:dialog.getAttribute('aria-modal') === 'true'};
    if (!state.hasExpectedName) report('dialog-name');
    if (state.open && doc.activeElement === nodes.opener) report('dialog-entry');
  }
  return {findings,evidence:{supported:true,target:nodes.target,...state},
    candidates:findings.length && !sessions.has(doc) ? [recipes.get(kind)] : []};
}

function saveAttributes(node,...attrs) {
  const saved = attrs.map(attr => [attr,node.getAttribute(attr)]);
  return () => {
    for (const [attr,value] of saved) {
      if (value === null) node.removeAttribute(attr);
      else node.setAttribute(attr,value);
    }
  };
}

function keyboard(event,key) {
  return event.isTrusted && event.key === key && !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing && !event.repeat;
}

// Observe browser-dispatched input and actual DOM/focus before and after its
// listeners. Mutators do not set any proof bit; synthetic events do not count.
function witness(doc,keyProbe,signal) {
  const samples = new WeakMap();
  doc.addEventListener('keydown',event => {
    if (!event.isTrusted || !doc.hasFocus()) return;
    const complete = keyProbe(event);
    if (complete) samples.set(event,complete);
  },{capture:true,signal});
  doc.addEventListener('keydown',event => samples.get(event)?.(),{signal});
}

function editForm(doc,nodes,session) {
  const {form,field,error,send,label} = nodes;
  const {signal} = session.listeners;
  const restoreField = saveAttributes(field,'aria-invalid','aria-describedby');
  const restoreError = saveAttributes(error,'hidden');
  const linked = doc.createElement('label');
  linked.htmlFor = field.id;
  linked.textContent = label.textContent;
  const status = doc.createElement('p');
  status.setAttribute('role','status');
  status.hidden = true;
  session.status = status;
  const proof = session.proof;
  const invalidState = () => ({
    errorFocus:focused(doc,field),errorDescription:shown(error) && field.getAttribute('aria-describedby') === error.id &&
      computeAccessibleDescription(field) === text(error),invalidState:shown(error) && !field.validity.valid &&
      field.getAttribute('aria-invalid') === 'true',invalidNotSubmitted:status.hidden,
  });
  const cleared = () => !shown(error) && !field.hasAttribute('aria-invalid') && !field.hasAttribute('aria-describedby') &&
    !computeAccessibleDescription(field);
  session.cleared = cleared;
  const submitted = () => shown(status) && status.getAttribute('role') === 'status' && text(status) === 'Contact form submitted.' && field.validity.valid;
  session.submitted = submitted;
  const activation = event => keyboard(event,'Enter') && !event.shiftKey &&
    (event.target === send || event.target === field) && focused(doc,event.target);
  witness(doc,event => {
    if (!activation(event)) return;
    const invalid = !field.validity.valid;
    // Require a transition on this key, not stale DOM from an earlier action.
    const wasClear = status.hidden && !shown(error);
    return () => {
      if (invalid) {
        proof.validSubmit = false;
        proof.trustedCorrection = false;
        if (wasClear || !proof.invalidKeyboard) {
          Object.assign(proof,invalidState());
          proof.invalidKeyboard = wasClear && event.defaultPrevented;
        }
      } else if (proof.invalidKeyboard && proof.errorFocus && proof.errorDescription && proof.invalidState &&
          proof.invalidNotSubmitted && proof.trustedCorrection && wasClear) {
        proof.validSubmit = event.defaultPrevented && cleared() && submitted();
      }
    };
  },signal);
  const clear = () => {
    error.hidden = true;
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
  };
  const submit = () => {
    if (!field.validity.valid) {
      status.hidden = true;
      status.textContent = '';
      error.hidden = false;
      field.setAttribute('aria-invalid','true');
      field.setAttribute('aria-describedby',error.id);
      field.focus();
    } else {
      clear();
      status.textContent = 'Contact form submitted.';
      status.hidden = false;
    }
  };
  doc.addEventListener('keydown',event => {
    if (!activation(event)) return;
    // Also works in a sandbox that disallows native form submissions.
    event.preventDefault();
    submit();
  },{capture:true,signal});
  send.addEventListener('click',event => {
    event.preventDefault();
    if (event.isTrusted) submit();
  },{signal});
  form.addEventListener('submit',event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  },{capture:true,signal});
  field.addEventListener('input',event => {
    if (!event.isTrusted) return;
    status.hidden = true;
    status.textContent = '';
    proof.validSubmit = false;
    proof.trustedCorrection = proof.invalidKeyboard && focused(doc,field) && field.validity.valid;
    if (field.validity.valid) clear();
  },{signal});
  label.replaceWith(linked);
  form.append(status);
  clear();
  return () => {
    restoreField();
    restoreError();
    linked.replaceWith(label);
    status.remove();
  };
}

function editModal(doc,nodes,session) {
  const {dialog,title,opener,first,close,outside,h1,h2} = nodes;
  const {signal} = session.listeners;
  const initialFocus = doc.activeElement;
  const restoreDialog = saveAttributes(dialog,'aria-labelledby','aria-modal','hidden');
  const background = [h1,h2,opener,outside];
  const restoreBackground = background.map(node => saveAttributes(node,'inert'));
  const proof = session.proof;
  const contained = () => shown(dialog) && background.every(node => node.inert) &&
    dialog.getAttribute('aria-modal') === 'true' && dialog.contains(doc.activeElement);
  const returned = () => dialog.hidden && !shown(dialog) && !dialog.hasAttribute('aria-modal') &&
    background.every(node => !node.inert) && focused(doc,opener);
  const enter = event => keyboard(event,'Enter') && !event.shiftKey;
  const initiallyOpen = shown(dialog);
  let managing = false;
  const open = () => {
    managing = true;
    dialog.hidden = false;
    for (const node of background) node.inert = true;
    dialog.setAttribute('aria-modal','true');
    first.focus();
  };
  const dismiss = () => {
    managing = false;
    dialog.hidden = true;
    dialog.removeAttribute('aria-modal');
    for (const restore of restoreBackground) restore();
    opener.focus();
  };
  witness(doc,event => {
    if (!focused(doc,event.target)) return;
    if (event.target === opener && !shown(dialog) && enter(event)) return () => {
      proof.entry = event.defaultPrevented && contained() && focused(doc,first) && shown(title) && nameIs(dialog,title);
      proof.wrapForward = proof.wrapBackward = proof.returned = false;
    };
    if (!proof.entry || !contained()) return;
    if (keyboard(event,'Tab')) {
      if (event.target === close && !event.shiftKey) return () => {
        proof.wrapForward = event.defaultPrevented && contained() && focused(doc,first);
      };
      if (event.target === first && event.shiftKey) return () => {
        proof.wrapBackward = event.defaultPrevented && contained() && focused(doc,close);
      };
    }
    if (keyboard(event,'Escape') || (event.target === close && enter(event))) return () => {
      proof.returned = event.defaultPrevented && returned();
    };
  },signal);
  doc.addEventListener('keydown',event => {
    if (!focused(doc,event.target)) return;
    let action;
    if (event.target === opener && !managing && enter(event)) action = open;
    else if (managing && dialog.contains(event.target)) {
      if (keyboard(event,'Escape') || (event.target === close && enter(event))) action = dismiss;
      if (keyboard(event,'Tab')) {
        if (event.target === close && !event.shiftKey) action = () => first.focus();
        if (event.target === first && event.shiftKey) action = () => close.focus();
      }
    }
    if (!action) return;
    event.preventDefault();
    action();
  },{capture:true,signal});
  doc.addEventListener('click',event => {
    if (event.target !== opener && event.target !== close) return;
    event.stopImmediatePropagation();
    if (!event.isTrusted) return;
    if (event.target === opener) open();
    else dismiss();
  },{capture:true,signal});
  doc.addEventListener('focusin',event => {
    if (managing && !dialog.contains(event.target)) first.focus();
  },{capture:true,signal});
  dialog.setAttribute('aria-labelledby',title.id);
  if (initiallyOpen) open();
  return () => {
    restoreDialog();
    for (const restore of restoreBackground) restore();
    if (initialFocus !== doc.body && initialFocus?.isConnected) initialFocus.focus();
  };
}

function applyEdit(doc,kind,edit,before) {
  if (sessions.has(doc)) throw new Error('REPAIR_ALREADY_APPLIED');
  const session = {kind,before,proof:{},listeners:new doc.defaultView.AbortController()};
  sessions.set(doc,session);
  try { session.restore = edit(session); }
  catch (error) { session.listeners.abort(); sessions.delete(doc); throw error; }
  return () => {
    session.listeners.abort();
    session.restore();
    sessions.delete(doc);
  };
}

export function prepareRepair(doc,kind,proposal) {
  const nodes = fixture(doc,kind);
  const before = collectRepair(doc,kind);
  const selected = proposal && Object.getOwnPropertyDescriptor(proposal,'recipe');
  if (!nodes || !proposal || typeof proposal !== 'object' || Array.isArray(proposal) ||
      Reflect.ownKeys(proposal).length !== 1 || !selected?.enumerable || !before.candidates.includes(selected.value))
    throw new Error('REPAIR_PROPOSAL_DENIED');
  const edit = kind === 'form' ? editForm : editModal;
  let rollback;
  return {
    diff:kind === 'form' ? formDiff : modalDiff,
    apply() {
      const live = fixture(doc,kind);
      if (!live || Object.keys(nodes).some(key => nodes[key] !== live[key]) || !collectRepair(doc,kind).candidates.includes(recipes.get(kind)))
        throw new Error('REPAIR_FIXTURE_CHANGED');
      rollback = applyEdit(doc,kind,session => edit(doc,live,session),collectRepair(doc,kind));
    },
    rollback() { rollback?.(); rollback = undefined; },
  };
}

export function checkRepair(doc,kind) {
  const nodes = fixture(doc,kind);
  const session = sessions.get(doc);
  const after = collectRepair(doc,kind);
  if (!nodes || session?.kind !== kind) return {verified:false,taskRecovered:false,verifiedPairs:[],checkpoints:{},before:session?.before??null,
    after,newIssues:session ? ['fixture-structure-changed'] : []};
  return kind === 'form' ? checkForm(nodes,session,after) : checkModal(doc,nodes,session,after);
}

function result(nodes,checkpoints,before,after,newIssues,task) {
  const verifiedPairs = newIssues.length ? [] : Object.keys(checkpoints).filter(check => checkpoints[check]).map(check => pair(check,nodes.target));
  const verified = verifiedPairs.length === Object.keys(checkpoints).length;
  return {verified,taskRecovered:verified && Object.values(task).every(x => x === true),verifiedPairs,checkpoints,before,after,newIssues,task};
}

function checkForm(nodes,session,after) {
  const {field,label,send,error,status,form} = nodes;
  const {proof,before} = session;
  const checkpoints = {
    'field-name':before.evidence.hasExpectedName === false && nameIs(field,label) && label.localName === 'label' && label.control === field,
    'error-focus':proof.invalidKeyboard === true && proof.errorFocus === true,
    'error-description':proof.invalidKeyboard === true && proof.errorDescription === true,
    'invalid-state':proof.invalidKeyboard === true && proof.invalidState === true,
  };
  const newIssues = [];
  if (!shown(label) || !shown(field) || !shown(send) || field.disabled || field.readOnly || field.tabIndex < 0 ||
      send.disabled || send.tabIndex < 0 || getRole(field) !== 'textbox' || getRole(send) !== 'button' ||
      computeAccessibleName(send) !== 'Send' || getRole(status) !== 'status' ||
      form.hasAttribute('action') || field.hasAttribute('name') || send.hasAttribute('formaction') ||
      [field,label,send,form,status,error].some(node => node.closest('[inert],[aria-hidden="true" i],[aria-disabled="true" i]')))
    newIssues.push('form-controls-or-status-regressed');
  if (proof.validSubmit && (!session.cleared() || !session.submitted())) newIssues.push('valid-result-regressed');
  if (proof.invalidKeyboard && !field.validity.valid && (!shown(error) ||
      field.getAttribute('aria-invalid') !== 'true' || computeAccessibleDescription(field) !== text(error))) newIssues.push('invalid-result-regressed');
  return result(nodes,checkpoints,before,after,newIssues,{invalidKeyboard:proof.invalidKeyboard === true,
    invalidNotSubmitted:proof.invalidNotSubmitted === true,trustedCorrection:proof.trustedCorrection === true,validSubmit:proof.validSubmit === true});
}

function checkModal(doc,nodes,session,after) {
  const {dialog,title,opener,first,close,outside,h1,h2} = nodes;
  const {proof,before} = session;
  const open = shown(dialog);
  const modalClaim = dialog.getAttribute('aria-modal') === 'true';
  const checkpoints = {
    'dialog-name':before.evidence.hasExpectedName === false && nameIs(dialog,title) && dialog.getAttribute('aria-labelledby') === title.id,
    'dialog-entry':proof.entry === true,
    'dialog-trap':proof.wrapForward === true && proof.wrapBackward === true,
    'dialog-return':proof.returned === true,
  };
  const newIssues = [];
  const controls = [[opener,'Open preferences'],[first,'Edit settings'],[close,'Close preferences'],[outside,'Continue outside dialog']];
  if (controls.some(([node,name]) => node.disabled || node.tabIndex < 0 || getRole(node) !== 'button' ||
      node.closest('[aria-hidden="true" i],[aria-disabled="true" i]') ||
      computeAccessibleName(node,{hidden:true}) !== name) || !shown(opener) || !shown(outside) ||
      dialog.closest('[inert],[aria-hidden="true"]') || first.inert || close.inert ||
      (open && (!shown(first) || !shown(close) || !shown(title)))) newIssues.push('dialog-controls-regressed');
  const background = [h1,h2,opener,outside];
  if (open ? (!modalClaim || !background.every(node => node.inert) || !dialog.contains(doc.activeElement)) :
      (dialog.hasAttribute('aria-modal') || background.some(node => node.inert)))
    newIssues.push('modal-containment-state-regressed');
  return result(nodes,checkpoints,before,after,newIssues,{keyboardEntry:proof.entry === true,
    wrapForward:proof.wrapForward === true,wrapBackward:proof.wrapBackward === true,
    closed:dialog.hidden && !open,returnedFocus:proof.returned === true});
}
