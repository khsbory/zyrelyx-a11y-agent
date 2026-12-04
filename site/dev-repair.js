import { computeAccessibleName, computeAccessibleDescription, getRole } from './dom-accessibility.js';

const sessions = new WeakMap();
const MAX_NODES = 64, MAX_VALUE = 512, MAX_OPERATIONS = 16;
const html = node => node?.namespaceURI === 'http://www.w3.org/1999/xhtml';
const pair = (check,target) => ({check,target});
const words = value => (value ?? '').trim().replace(/\s+/g,' ');
const text = node => words(node?.textContent);
const matches = (node,css) => node?.matches(css) === true;
const tokens = value => words(value).split(' ').filter(Boolean);
const references = (node,attr,other) => !!other?.id && tokens(node.getAttribute(attr)).includes(other.id);
const shown = node => node?.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}) === true;
const unavailable = (node,scope) => {
  for (let p=node; p && p!==scope; p=p.parentElement) {
    if (matches(p,'[inert],[aria-hidden="true" i],[aria-disabled="true" i]')) return true;
  }
  return matches(node,':disabled');
};
const focusable = (node,scope) => html(node) && node.tabIndex >= 0 && !unavailable(node,scope);
const name = node => node ? words(computeAccessibleName(node,{hidden:true})) : '';
const description = node => words(computeAccessibleDescription(node));
const focused = (doc,node) => !!node && doc.hasFocus() && doc.activeElement===node;
const button = node => html(node) && getRole(node)==='button';
const textField = node => matches(node,'textarea,input:not([type]),input:is([type=text i],[type=email i],[type=url i],[type=tel i],[type=search i],[type=number i],[type=password i])') && !node.readOnly;
const tabbable = 'a[href],button,input,textarea,select,summary,[tabindex],[contenteditable="true"]';

const dialogKind = kind => kind==='modal' || kind==='dialog';

function unique(doc,selector) {
  try { const rows=doc.querySelectorAll(selector); return rows.length===1 ? rows[0] : null; }
  catch { return null; }
}

function selectorFor(doc,node) {
  if (!html(node) || !doc.body?.contains(node)) return null;
  const path=[];
  // Keep canonical selectors interoperable with the independent collector.
  for (let p=node; p; p=p.parentElement) {
    if (p.id && p.id.length<=MAX_VALUE) {
      const anchor=`#${doc.defaultView.CSS.escape(p.id)}`;
      if (unique(doc,anchor)===p) { path.unshift(anchor); break; }
    }
    let index=1;
    for (let s=p.previousElementSibling; s; s=s.previousElementSibling) if (s.localName===p.localName) index++;
    const tag=doc.defaultView.CSS.escape(p.localName);
    path.unshift(p.parentElement ? `${tag}:nth-of-type(${index})` : tag);
  }
  const selector=path.join(' > ');
  return selector.length<=MAX_VALUE && unique(doc,selector)===node ? selector : null;
}

function validSamples(doc,field) {
  // Test only synthetic values against a detached copy of declarative constraints.
  const samples=new Set(({email:['repair@example.invalid'],url:['https://example.invalid/'],tel:['5550100'],number:['1','0']})[field.type] ?? ['Sample text']);
  const copy=doc.implementation.createHTMLDocument().importNode(field,false);
  if (field.type==='number') {
    for (const attr of ['min','max']) if (field.hasAttribute(attr)) samples.add(field.getAttribute(attr));
  }
  for (const sample of ['','1234567890','Sample','not-valid','-1']) samples.add(sample);
  let valid=null,invalid=null;
  for (const sample of samples) {
    if (sample.length>MAX_VALUE) continue;
    copy.value=sample;
    if (copy.value!==sample || (sample && ((field.minLength>=0 && sample.length<field.minLength) || (field.maxLength>=0 && sample.length>field.maxLength)))) continue;
    if (copy.validity.valid) valid??=sample;
    else invalid??=sample;
  }
  return {valid,invalid};
}

function labelingSource(doc,field) {
  const choices=[...tokens(field.getAttribute('aria-labelledby')).map(id=>doc.getElementById(id)),...(field.labels??[])];
  const explicit=choices.filter(node=>node && shown(node) && text(node));
  if (explicit.length) return explicit[0];
  const previous=field.previousElementSibling ?? field.parentElement?.previousElementSibling;
  if (matches(previous,'label,span,p,strong,b') && !previous.querySelector(tabbable) &&
      (!matches(previous,'label') || !previous.control || previous.control===field) &&
      shown(previous) && text(previous)) return previous;
  return null;
}

function errorSource(doc,field,form) {
  const lookup=attr=>tokens(field.getAttribute(attr)).map(id=>doc.getElementById(id)).filter(node=>node && form.contains(node) && text(node));
  const linked=lookup('aria-errormessage');
  if (linked.length===1) return linked[0];
  const adjacent=field.nextElementSibling ?? field.parentElement?.nextElementSibling;
  const hint=node=>matches(node,'[role="alert"], [aria-live], [data-error]') || /(?:^|[-_])(?:error|invalid)(?:$|[-_])/i.test(node.id);
  const described=lookup('aria-describedby').filter(node=>hint(node) || node.hidden || node===adjacent);
  if (described.length===1) return described[0];
  if (adjacent && form.contains(adjacent) && matches(adjacent,'p,span,div,small,output') && text(adjacent) &&
      !adjacent.querySelector(tabbable) && (adjacent.hidden || hint(adjacent) || (form.noValidate && !field.validity.valid))) return adjacent;
  return null;
}

function formRoute(doc) {
  const routes=[];
  for (const form of doc.forms) {
    if (!shown(form) || unavailable(form)) continue;
    const controls=[...form.elements];
    const submits=controls.filter(n=>matches(n,'button,input[type="submit" i]') && n.type==='submit' && focusable(n) && shown(n));
    const fields=controls.filter(n=>textField(n) && n.willValidate && focusable(n) && shown(n)).map(field=>({field,error:errorSource(doc,field,form),...validSamples(doc,field)}));
    const candidates=fields.filter(f=>f.invalid!==null || f.error);
    if (submits.length!==1 || candidates.length!==1) continue;
    const {field,error,valid,invalid}=candidates[0];
    routes.push({form,field,submit:submits[0],error,label:labelingSource(doc,field),valid,invalid});
  }
  return routes.length===1 ? routes[0] : null;
}

function modalStops(container,open=shown(container)) {
  return [...container.querySelectorAll(tabbable)].filter(node=>{
    if (!focusable(node,container) || node.type==='hidden' || node.closest('dialog,[role="dialog" i],[role="alertdialog" i]')!==container) return false;
    if (open) return shown(node);
    for(let p=node; p!==container; p=p.parentElement) {
      const css=p.ownerDocument.defaultView.getComputedStyle(p);
      if (p.hidden || css.display==='none' || css.visibility==='hidden') return false;
    }
    return true;
  }).sort((a,b)=>(a.tabIndex||Infinity)-(b.tabIndex||Infinity));
}

function modalRoute(doc) {
  const containers=[...doc.querySelectorAll('dialog,[role="dialog" i],[role="alertdialog" i]')].filter(html);
  const buttons=[...doc.querySelectorAll('button,[role="button" i],input[type="button" i],a[href]')];
  const routes=[];
  for (const container of containers) {
    const title=[...tokens(container.getAttribute('aria-labelledby')).map(id=>doc.getElementById(id)),...container.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading" i]')]
      .find(n=>n && container.contains(n) && !n.hidden && text(n));
    const available=n=>html(n) && !container.contains(n) && (button(n) || n.localName==='a') && shown(n) && n.tabIndex>=0 && !n.matches(':disabled');
    const openers=buttons.filter(n=>available(n) && (references(n,'aria-controls',container) || references(n,'commandfor',container) || (container.id && n.getAttribute('href')===`#${container.id}`)));
    const previous=container.previousElementSibling;
    const opener=openers.length===1 ? openers[0] : openers.length===0 && containers.length===1 && previous && available(previous) && button(previous) ? previous : null;
    const stops=modalStops(container);
    const closes=stops.filter(n=>button(n) && (n.form?.method==='dialog' && n.type==='submit' || ['close','request-close'].includes(n.getAttribute('command')) && references(n,'commandfor',container)));
    if (title && opener && stops.length) routes.push({container,opener,title,first:stops[0],last:stops.at(-1),close:closes.length===1 ? closes[0] : null});
  }
  return routes.length===1 ? routes[0] : null;
}

function errorLinked(field,error) {
  return !!error && shown(error) && references(field,'aria-describedby',error) && !!text(error) && description(field).includes(text(error));
}

function discover(doc,kind) {
  const findings=[], nodes=[], map=new Map(), nodeRows=new Map();
  function add(node,purpose) {
    if (!node || map.size>=MAX_NODES && !nodeRows.has(node)) return null;
    let row=nodeRows.get(node);
    if (!row) {
      const selector=selectorFor(doc,node);
      if (!selector) return null;
      const namingSource=['title','label','control'].includes(purpose);
      const observedText=namingSource && !node.matches('input,textarea,select,[contenteditable]')
        ? [...node.childNodes].filter(child=>child.nodeType===3).map(child=>child.nodeValue).join(' ').replace(/\s+/g,' ').trim() : '';
      row={selector,tag:node.localName,role:getRole(node),name:name(node).slice(0,MAX_VALUE),text:observedText.slice(0,MAX_VALUE),purposes:[]};
      nodeRows.set(node,row); map.set(selector,node); nodes.push(row);
    }
    if (!row.purposes.includes(purpose)) row.purposes.push(purpose);
    return row.selector;
  }
  const route=kind==='form' ? formRoute(doc) : dialogKind(kind) ? modalRoute(doc) : null;
  let task=null;
  if (route) {
    const keys=kind==='form' ? ['form','field','submit','error'] : ['container','opener','title','first','last','close'];
    task=Object.fromEntries(keys.map(key=>[key,add(route[key],key)]));
    if (keys.some(key=>route[key] && !task[key])) task=null;
    if (task && kind==='form') {
      const {field,error,label,submit,valid,invalid}=route;
      Object.assign(task,{valid,invalid});
      add(label,'label');
      if (!name(field)) findings.push(pair('field-name',task.field));
      if (!field.validity.valid && shown(error)) {
        if (doc.activeElement===submit) findings.push(pair('error-focus',task.field));
        if (field.getAttribute('aria-invalid')!=='true') findings.push(pair('invalid-state',task.field));
        if (!errorLinked(field,error)) findings.push(pair('error-description',task.field));
      }
    } else if (task) {
      const {container,opener}=route;
      if (!name(container)) findings.push(pair('dialog-name',task.container));
      if (shown(container) && doc.activeElement===opener) findings.push(pair('dialog-entry',task.container));
    }
  }
  // Supplement the task with bounded, semantic controls and explicit relationships.
  for (const node of doc.querySelectorAll('button,[role="button" i],input[type="checkbox" i],[role="status" i],[role="alert" i],[role="log" i],[aria-live]')) {
    if (map.size>=MAX_NODES) break;
    if (!shown(node) || unavailable(node)) continue;
    add(node,'control');
    for (const id of [...tokens(node.getAttribute('aria-controls')), ...tokens(node.getAttribute('popovertarget'))]) add(doc.getElementById(id),'controlled');
  }
  return {public:{kind,findings,nodes,task},map,route:task ? route : null,nodeRows};
}

export function collectRepair(doc,kind) { return discover(doc,kind).public; }

function deny() { throw new Error('REPAIR_PROPOSAL_DENIED'); }
function record(obj,keys) {
  if (!obj || typeof obj!=='object' || Array.isArray(obj) || Reflect.ownKeys(obj).length!==keys.length) deny();
  return Object.fromEntries(keys.map(key=>{
    const prop=Object.getOwnPropertyDescriptor(obj,key);
    if (!prop?.enumerable || !Object.hasOwn(prop,'value')) deny();
    return [key,prop.value];
  }));
}
function normalize(proposal) {
  const {operations}=record(proposal,['operations']);
  if (!Array.isArray(operations) || !operations.length || operations.length>MAX_OPERATIONS) deny();
  return Array.from({length:operations.length},(_,i)=>{
    const descriptor=Object.getOwnPropertyDescriptor(operations,i);
    if (!descriptor || !Object.hasOwn(descriptor,'value')) deny();
    const item=record(descriptor.value,['op','target','related','value']);
    const bounded=x=>typeof x==='string' && x.length>0 && x.length<=MAX_VALUE && !/[\u0000-\u001f\u007f]/.test(x);
    if (!bounded(item.op) || !bounded(item.target) || !(item.related===null || bounded(item.related)) || !(item.value===null || bounded(item.value))) deny();
    return item;
  });
}

const nativeActivation = node => matches(node,'button,input,a[href],summary');
const plainControl = node => button(node) && !matches(node,'button[type="submit" i],input[type="submit" i]') && !(node.form && node.type==='submit');
const activator = node => !!node && (plainControl(node) || matches(node,'a[href]'));
const expanded = node => node.hasAttribute('popover') ? node.matches(':popover-open') : shown(node);
function backgroundNodes(container,doc) {
  const nodes=[];
  for (let p=container; p && p!==doc.body; p=p.parentElement) {
    for (const n of p.parentElement.children) if (n!==p && html(n) && !matches(n,'script,style,template,link')) nodes.push(n);
  }
  return nodes;
}

function compile(doc,kind,operations,allowed) {
  const scan=discover(doc,kind), route=scan.route;
  const bound=new Map(), attrs=new Map(), calls=[], effects=[], expectations=[];
  const ids=new Set(), conflicts=new Set();
  const selectors=Object.fromEntries([...scan.map].map(([key,node])=>[key,node]));
  let mark=false, focus=false, dialog=false, statusParent=null;
  function bind(selector) {
    if (selector===null) return null;
    const node=Object.hasOwn(selectors,selector) ? selectors[selector] : null;
    if (!node || allowed && !allowed.has(selector) || unique(doc,selector)!==node) deny();
    bound.set(selector,node);
    return node;
  }
  function controlled(node,attributes) {
    const refs=new Set(attributes.flatMap(key=>tokens(node.getAttribute(key))));
    if (refs.size!==1) return null;
    const target=doc.getElementById([...refs][0]);
    const selector=scan.nodeRows.get(target)?.selector;
    return selector ? bind(selector) : null;
  }
  function attr(node,key,value) {
    if (!attrs.has(node)) attrs.set(node,new Map());
    const changes=attrs.get(node);
    if (changes.has(key) && changes.get(key)!==value) deny();
    changes.set(key,value);
  }
  function id(node) {
    const planned=attrs.get(node)?.get('id');
    if (planned) return planned;
    if (node.id && !/\s/.test(node.id) && unique(doc,`#${doc.defaultView.CSS.escape(node.id)}`)===node) return node.id;
    // Do not rewrite ambiguous existing IDs; other page code may own them.
    if (node.id) deny();
    let i=1;
    while (doc.getElementById(`repair-ref-${i}`) || ids.has(`repair-ref-${i}`)) i++;
    const result=`repair-ref-${i}`;
    ids.add(result); attr(node,'id',result);
    return result;
  }
  function claim(target,key) {
    const claim=`${key}\0${target}`;
    if (conflicts.has(claim)) deny();
    conflicts.add(claim);
  }
  function call(op,label) { calls.push(`${op.op}(${JSON.stringify(op.target)}, ${JSON.stringify(op.related)}, ${JSON.stringify(op.value)}) // ${label}`); }
  for (const operation of operations) {
    const {op,target,related,value}=operation;
    const node=bind(target), source=bind(related);
    claim(target,op);
    switch (op) {
      case 'linkLabel': {
        if (kind!=='form' || node!==route?.field || !source || source!==route.label || value!==null || !shown(source) || !text(source)) deny();
        claim(target,'name');
        if (matches(source,'label') && !source.contains(node) && !node.hasAttribute('aria-labelledby') && !node.hasAttribute('aria-label')) attr(source,'for',id(node));
        else if (!matches(source,'label') || !source.contains(node) || node.hasAttribute('aria-labelledby') || node.hasAttribute('aria-label')) attr(node,'aria-labelledby',id(source));
        expectations.push(()=>name(node)===text(source) && !!text(source));
        break;
      }
      case 'setAccessibleName': {
        const role=getRole(node);
        if (!['button','link','textbox','combobox','checkbox','radio','switch','dialog','alertdialog','searchbox','spinbutton','img'].includes(role)) deny();
        const root=route?.container;
        const labelText=source && words(text(source));
        if (source===node || source && (!labelText || labelText.length>MAX_VALUE || !(shown(source) || source===route?.title && root?.contains(source)))) deny();
        if (source && value!==null && words(value)!==labelText) deny();
        // Literal labels must be exact observed visible text, not model copy.
        const groundedLabel=!source && value && [...scan.nodeRows].find(([n,row])=>
          (!allowed || allowed.has(row.selector)) && shown(n) && !matches(n,'form,section,dialog') && (text(n)===value || name(n)===value));
        if (!source && !groundedLabel) deny();
        if (groundedLabel) bind(groundedLabel[1].selector);
        claim(target,'name');
        const expected=source ? labelText : words(value);
        if (source) attr(node,'aria-labelledby',id(source));
        else { attr(node,'aria-labelledby',null); attr(node,'aria-label',expected); }
        expectations.push(()=>name(node)===expected);
        break;
      }
      case 'markInvalidAndDescribe':
        if (kind!=='form' || node!==route?.field || !source || source!==route.error || value!==null) deny();
        id(source); mark=true;
        call(operation,'On local validation, show and associate the invalid field’s error; clear on correction');
        break;
      case 'focusFirstInvalidOnSubmit':
        if (kind!=='form' || node!==route?.form || source || value!==null) deny();
        focus=true;
        call(operation,'Cancel actual submission and focus the first invalid control');
        break;
      case 'dialogize': {
        const title=bind(value);
        if (!dialogKind(kind) || node!==route?.container || !source || source!==route.opener || !activator(source) || !title || title!==route.title || unavailable(node) || node.localName!=='dialog' && !shown(node) && !node.hidden) deny();
        if (route.close && !plainControl(route.close) && route.close.form?.method!=='dialog') deny();
        claim(target,'name');
        attr(node,'aria-labelledby',id(title));
        if (shown(node)) {
          attr(node,'aria-modal','true');
          for (const sibling of backgroundNodes(node,doc)) attr(sibling,'inert','');
        }
        dialog=true;
        call(operation,'On activation, expose modal semantics, contain Tab and restore opener focus on dismissal');
        expectations.push(()=>name(node)===text(title) && !!text(title));
        break;
      }
      case 'setExpanded': {
        const region=source ?? controlled(node,['aria-controls','popovertarget']);
        if (!plainControl(node) || !region || region===node || !(references(node,'aria-controls',region) || references(node,'popovertarget',region)) || value!==null && value!==String(expanded(region))) deny();
        attr(node,'aria-expanded',String(expanded(region)));
        effects.push({type:op,node,source:region});
        call(operation,'Mirror the observed visibility of the explicitly controlled element');
        expectations.push(()=>node.getAttribute('aria-expanded')===String(expanded(region)));
        break;
      }
      case 'setPressed': {
        const state=source ?? controlled(node,['aria-controls']);
        if (!plainControl(node) || !matches(state,'input[type="checkbox" i]') || !references(node,'aria-controls',state) || value!==null && value!==String(state.checked)) deny();
        attr(node,'aria-pressed',String(state.checked));
        effects.push({type:op,node,source:state});
        call(operation,'Mirror the checked state of the explicitly controlled checkbox');
        expectations.push(()=>node.getAttribute('aria-pressed')===String(state.checked));
        break;
      }
      case 'makeLiveRegion':
        if (source || !['polite','assertive'].includes(value) || !(matches(node,'[role="alert" i],[role="log" i],[role="status" i],[aria-live]') || node===route?.error) || node.querySelector(tabbable)) deny();
        attr(node,'aria-live',value);
        expectations.push(()=>node.getAttribute('aria-live')===value);
        break;
      case 'makeKeyboardOperable':
        if (source || value!==null || !button(node) || nativeActivation(node) || unavailable(node) || !shown(node)) deny();
        if (node.tabIndex<0) attr(node,'tabindex','0');
        effects.push({type:op,node});
        call(operation,'Route trusted Enter and Space to the existing button click action');
        expectations.push(()=>focusable(node) && shown(node));
        break;
      default: deny();
    }
  }
  if (mark || focus) {
    const {form,field,submit,error}=route;
    // The local path cannot safely guess how to repair other validating fields.
    if ([...form.elements].some(n=>n!==field && n.willValidate && !n.validity.valid)) deny();
    if (mark) {
      if (!shown(error) && !error.hidden) deny();
      attr(error,'hidden','');
      attr(field,'aria-invalid',null);
      const rest=tokens(field.getAttribute('aria-describedby')).filter(token=>token!==(attrs.get(error)?.get('id') ?? error.id));
      attr(field,'aria-describedby',rest.join(' ') || null);
    }
    for (const key of ['form','field','submit',...(mark ? ['error'] : [])]) bind(scan.public.task[key]);
    if (!form.contains(submit) || !form.contains(field)) deny();
    statusParent=form;
  }
  if (dialog) for (const key of ['container','opener','title','first','last','close']) bind(scan.public.task[key]);
  return {scan,bound,attrs,calls,effects,expectations,mark,focus,dialog,statusParent};
}

function setAttr(node,key,value) {
  if (value===null) node.removeAttribute(key); else node.setAttribute(key,value);
}
function createStatus(doc) {
  const status=doc.createElement('p');
  status.setAttribute('role','status');
  status.hidden=true;
  return status;
}

function markupDiff(doc,{attrs,calls,statusParent,scan}) {
  const scratch=doc.implementation.createHTMLDocument();
  const roots=new Set(attrs.keys());
  if (statusParent) roots.add(statusParent);
  const changes=['--- DOM before','+++ DOM after'];
  for (const root of roots) {
    if ([...roots].some(n=>n!==root && n.contains(root))) continue;
    const before=root.outerHTML;
    if (before.length>24000) deny();
    const cloned=scratch.importNode(root,true);
    const original=[root,...root.querySelectorAll('*')];
    const copies=[cloned,...cloned.querySelectorAll('*')];
    original.forEach((node,i)=>{
      for (const [key,value] of attrs.get(node) ?? []) setAttr(copies[i],key,value);
      if (node===statusParent) copies[i].append(createStatus(scratch));
    });
    const after=cloned.outerHTML;
    if (before===after) continue;
    changes.push(`@@ ${scan.nodeRows.get(root)?.selector ?? selectorFor(doc,root) ?? 'affected element'} @@`,...before.split('\n').map(x=>`-${x}`),...after.split('\n').map(x=>`+${x}`));
  }
  if (calls.length) changes.push('@@ approved runtime calls @@',...calls.map(call=>`+ ${call}`));
  const diff=changes.join('\n');
  if (changes.length===2 || diff.length>64000) deny();
  return diff;
}

function keyboard(event) {
  return event.isTrusted && !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing && !event.repeat;
}
const activate = e => !e.shiftKey && (e.key==='Enter' || e.key===' ');
function formActivation(event,{field,submit}) {
  return (event.target===field && event.key==='Enter' || event.target===submit && activate(event)) && !event.shiftKey;
}
function intercept(event) { event.preventDefault(); event.stopImmediatePropagation(); }
function snapshot(node,keys) {
  const saved=keys.map(k=>[k,node.getAttribute(k)]);
  return ()=>{for (const [key,value] of saved) setAttr(node,key,value);};
}

function installForm(doc,{scan,mark,focus},session) {
  const {form,field,error}=scan.route;
  const {signal}=session.mutations;
  const status=createStatus(doc);
  form.append(status);
  session.status=status;
  session.undo.push(()=>status.remove());
  const restoreField=snapshot(field,['aria-invalid','aria-describedby']);
  const restoreError=mark ? snapshot(error,['hidden']) : null;
  session.undo.push(restoreField);
  if (restoreError) session.undo.push(restoreError);
  const clear=()=>{if (mark) {restoreField(); restoreError();}};
  const run=()=>{
    status.hidden=true;
    const invalid=[...form.elements].filter(node=>node.willValidate && !node.validity.valid);
    if (invalid.length) {
      if (mark && invalid.includes(field)) {
        error.hidden=false;
        field.setAttribute('aria-invalid','true');
        field.setAttribute('aria-describedby',[...new Set([...tokens(field.getAttribute('aria-describedby')),error.id])].join(' '));
      }
      if (focus) invalid.find(node=>focusable(node) && shown(node))?.focus();
      return;
    }
    clear();
    status.textContent='Form validated locally.';
    status.hidden=false;
  };
  // Native defaults and author submit handlers are bypassed for this local-only
  // task, including inside a sandbox in which native submission cannot fire.
  doc.addEventListener('keydown',event=>{
    if (!keyboard(event) || !event.cancelable || !formActivation(event,scan.route) || !focused(doc,event.target)) return;
    intercept(event); run();
  },{capture:true,signal});
  doc.addEventListener('click',event=>{
    const submit=event.target.closest?.('button,input');
    if (submit?.form!==form || !['submit','image'].includes(submit.type)) return;
    intercept(event); if (event.isTrusted && !submit.matches(':disabled')) run();
  },{capture:true,signal});
  doc.addEventListener('submit',event=>{if (event.target===form) intercept(event);},{capture:true,signal});
  field.addEventListener('input',event=>{
    if (!event.isTrusted) return;
    status.hidden=true;
    if (field.validity.valid) clear();
  },{signal});
}

function installModal(doc,{scan},session) {
  const route=scan.route;
  const {container,opener,close}=route;
  const {signal}=session.mutations;
  const native=container.localName==='dialog';
  const initialFocus=doc.activeElement;
  const restore=snapshot(container,['hidden','aria-modal']);
  const wasShown=shown(container), wasOpen=native && container.open, wasModal=native && container.matches(':modal');
  const background=backgroundNodes(container,doc);
  const restoreBackground=background.map(n=>snapshot(n,['inert']));
  let managing=false;
  const restoreInert=()=>restoreBackground.forEach(fn=>fn());
  const enter=()=>{
    if (managing) return;
    container.hidden=false;
    if (native && !container.matches(':modal')) {
      if (container.open) container.close();
      container.showModal();
    }
    if (!shown(container)) return;
    managing=true;
    for (const n of background) n.inert=true;
    container.setAttribute('aria-modal','true');
    modalStops(container)[0]?.focus();
  };
  const dismiss=()=>{
    if (!managing) return;
    managing=false;
    if (native) container.close(); else container.hidden=true;
    container.removeAttribute('aria-modal');
    restoreInert();
    opener.focus();
  };
  session.undo.push(()=>{
    managing=false;
    restoreInert();
    if (native && (container.open!==wasOpen || container.matches(':modal')!==wasModal)) {
      if (container.open) container.close();
      if (wasModal) container.showModal(); else if (wasOpen) container.show();
    }
    restore();
    if (initialFocus!==doc.body && initialFocus?.isConnected) initialFocus.focus();
  });
  doc.addEventListener('keydown',event=>{
    if (!keyboard(event) || !event.cancelable || !focused(doc,event.target)) return;
    let action;
    if (event.target===opener && !managing && activate(event)) action=enter;
    else if (managing && container.contains(event.target)) {
      if (event.key==='Escape' || event.target===close && activate(event)) action=dismiss;
      else if (event.key==='Tab') {
        const stops=modalStops(container), first=stops[0], last=stops.at(-1);
        if (event.target===last && !event.shiftKey) action=()=>first.focus();
        else if (event.target===first && event.shiftKey) action=()=>last.focus();
      }
    }
    if (action) {intercept(event); action();}
  },{capture:true,signal});
  doc.addEventListener('click',event=>{
    const isOpener=opener.contains(event.target), isClose=close?.contains(event.target);
    if (!isOpener && !isClose) return;
    intercept(event);
    if (event.isTrusted) (isOpener ? enter : dismiss)();
  },{capture:true,signal});
  doc.addEventListener('focusin',event=>{
    if (managing && !container.contains(event.target)) modalStops(container)[0]?.focus();
  },{capture:true,signal});
  if (native) container.addEventListener('cancel',event=>{if (event.isTrusted && managing) {event.preventDefault(); dismiss();}},{signal});
  if (wasShown) enter();
}

function installEffects(doc,effects,session) {
  const {signal}=session.mutations;
  for (const {type,node,source} of effects) {
    if (type==='makeKeyboardOperable') {
      node.addEventListener('keydown',event=>{
        if (!keyboard(event) || !activate(event) || event.defaultPrevented || !focused(doc,node) || unavailable(node)) return;
        event.preventDefault(); node.click();
      },{signal});
    } else {
      const attr=type==='setExpanded' ? 'aria-expanded' : 'aria-pressed';
      const read=()=>type==='setExpanded' ? expanded(source) : source.checked;
      const sync=()=>setAttr(node,attr,String(read()));
      for (const event of ['change','input','toggle']) source.addEventListener(event,sync,{signal});
      if (type==='setExpanded') {
        const observer=new doc.defaultView.MutationObserver(sync);
        for (let p=source; p && p!==doc.documentElement; p=p.parentElement) observer.observe(p,{attributes:true,attributeFilter:['hidden','open','class','style']});
        session.undo.push(()=>observer.disconnect());
      }
    }
  }
}

// Observation is intentionally independent from the mutation listeners. The
// capture sample precedes page/repair handlers; the matching physical keyup
// samples the settled DOM after default activation and focus changes.
function observeKeys(doc,signal,probe) {
  const pending=new Map(), win=doc.defaultView;
  win.addEventListener('keydown',event=>{
    if (!keyboard(event) || !focused(doc,event.target)) return;
    pending.delete(event.code || event.key);
    const complete=probe(event);
    if (complete) pending.set(event.code || event.key,complete);
  },{capture:true,signal});
  win.addEventListener('keyup',event=>{
    if (!keyboard(event)) return;
    const code=event.code || event.key;
    const complete=pending.get(code);
    pending.delete(code);
    if (doc.hasFocus()) complete?.();
  },{capture:true,signal});
  win.addEventListener('blur',()=>pending.clear(),{signal});
}

function formClear(field,error) {
  return !shown(error) && field.getAttribute('aria-invalid')!=='true' && !references(field,'aria-describedby',error);
}

function observeForm(doc,route,session) {
  const {form,field,error}=route;
  const {status,proof}=session;
  const {signal}=session.witness;
  doc.defaultView.addEventListener('submit',event=>{
    if (event.target===form && event.isTrusted) proof.nativeSubmission=true;
  },{capture:true,signal});
  field.addEventListener('input',event=>{
    if (!event.isTrusted || !focused(doc,field)) return;
    proof.validSubmit=false;
    proof.trustedCorrection=proof.invalidKeyboard===true && field.validity.valid;
  },{signal});
  observeKeys(doc,signal,event=>{
    if (!formActivation(event,route)) return;
    const invalid=!field.validity.valid, hadError=shown(error), hadStatus=shown(status);
    return ()=>{
      if (!event.defaultPrevented || proof.nativeSubmission) return;
      if (invalid) {
        proof.validSubmit=proof.trustedCorrection=false;
        proof.errorFocus=focused(doc,field);
        proof.invalidState=field.getAttribute('aria-invalid')==='true';
        proof.errorDescription=errorLinked(field,error);
        proof.invalidNotSubmitted=!shown(status);
        proof.invalidKeyboard=!field.validity.valid && proof.invalidNotSubmitted && proof.errorFocus &&
          (!error || !hadError && shown(error));
      } else if (proof.invalidKeyboard && proof.trustedCorrection) {
        proof.validSubmit=field.validity.valid && formClear(field,error) &&
          ((!hadStatus && shown(status) && getRole(status)==='status' && !!text(status)) || (hadError && !shown(error)));
      }
    };
  });
}

function observeModal(doc,route,session) {
  const {container,opener,title,first,last,close}=route;
  const {proof}=session;
  const contained=()=>shown(container) && container.getAttribute('aria-modal')==='true' && container.contains(doc.activeElement) &&
    backgroundNodes(container,doc).every(node=>node.inert);
  observeKeys(doc,session.witness.signal,event=>{
    if (event.target===opener && !shown(container) && activate(event)) return ()=>{
      proof.entry=contained() && focused(doc,first) && shown(title) && name(container)===text(title);
      proof.wrapForward=proof.wrapBackward=proof.returned=false;
    };
    if (!proof.entry || !contained()) return;
    if (event.key==='Tab' && event.target===last && !event.shiftKey) return ()=>{proof.wrapForward=contained() && focused(doc,first);};
    if (event.key==='Tab' && event.target===first && event.shiftKey) return ()=>{proof.wrapBackward=contained() && focused(doc,last);};
    if (event.key==='Escape' || event.target===close && activate(event)) return ()=>{
      proof.returned=!shown(container) && container.getAttribute('aria-modal')!=='true' && focused(doc,opener);
    };
  });
}

function protectedControls(doc,route) {
  if (!route) return [];
  const scope=route.container ?? route.form;
  const candidates=scope.querySelectorAll(tabbable);
  const outside=route.container ? [...doc.querySelectorAll(tabbable)].filter(n=>!scope.contains(n) && shown(n) && focusable(n)) : [];
  return [...new Set([...candidates,...outside])].filter(n=>focusable(n,scope)).slice(0,MAX_NODES)
    .map(node=>({node,role:getRole(node),name:name(node),visible:shown(node),inside:scope.contains(node)}));
}

function sameMap(a,b) {return a.size===b.size && [...a].every(([key,node])=>b.get(key)===node);}
function allowedSelectors(grounds) {
  if (grounds===undefined) return null;
  if (!Array.isArray(grounds?.nodes) || grounds.nodes.length>MAX_NODES) deny();
  return new Set(grounds.nodes.map(row=>row?.selector).filter(s=>typeof s==='string'));
}

export function prepareRepair(doc,kind,proposal,grounds) {
  const operations=normalize(proposal), allowed=allowedSelectors(grounds);
  // A grounded task permits edits to its evidenced controls, not every node
  // included as model context. The compile step separately checks each relation.
  const task=grounds?.task??collectRepair(doc,kind).task;
  if(task && operations.some(({op,target})=>kind==='form'
    ? (op==='focusFirstInvalidOnSubmit'?target!==task.form:target!==task.field)
    : dialogKind(kind) && target!==task.container)) deny();
  const plan=compile(doc,kind,operations,allowed);
  const diff=markupDiff(doc,plan);
  let active=null;
  function rollback() {
    if (!active) return;
    const session=active;
    active=null;
    session.witness.abort(); session.mutations.abort();
    sessions.delete(doc);
    for (const restore of session.undo.reverse()) restore();
  }
  return {diff,apply() {
    if (sessions.has(doc)) throw new Error('REPAIR_ALREADY_APPLIED');
    const current=compile(doc,kind,operations,allowed);
    if (!sameMap(plan.bound,current.bound) || markupDiff(doc,current)!==diff) throw new Error('REPAIR_GROUNDS_CHANGED');
    const session={kind,before:current.scan.public,plan:current,proof:{},undo:[],controls:protectedControls(doc,current.scan.route),
      mutations:new doc.defaultView.AbortController(),witness:new doc.defaultView.AbortController()};
    active=session; sessions.set(doc,session);
    try {
      for (const [node,attrs] of current.attrs) {
        const changed=[...attrs].filter(([key])=>!current.dialog || !['inert','aria-modal'].includes(key));
        session.undo.push(snapshot(node,changed.map(([key])=>key)));
        for (const [key,value] of changed) setAttr(node,key,value);
      }
      if (current.statusParent) installForm(doc,current,session);
      if (current.dialog) installModal(doc,current,session);
      installEffects(doc,current.effects,session);
      // Bind only to the applied DOM. Initial focus/visibility changes are not evidence.
      if (current.statusParent) observeForm(doc,current.scan.route,session);
      if (current.dialog) observeModal(doc,current.scan.route,session);
    } catch (error) {rollback(); throw error;}
  },rollback};
}

export function checkRepair(doc,kind) {
  const session=sessions.get(doc), after=collectRepair(doc,kind);
  const result={verified:false,taskRecovered:false,verifiedPairs:[],checkpoints:{},before:null,after,newIssues:[],task:null};
  if (!session || session.kind!==kind) return result;
  const {before,proof,plan,controls,status}=session;
  const {checkpoints,newIssues}=result;
  result.before=before;
  const route=plan.scan.route;
  const namingTargets=new Set([...plan.attrs].filter(([,attrs])=>attrs.has('aria-label') || attrs.has('aria-labelledby')).map(([n])=>n));
  if (plan.scan.route?.field) namingTargets.add(plan.scan.route.field);
  if ([...plan.bound.values()].some(n=>!n.isConnected) || route && Object.values(route).some(n=>html(n) && !n.isConnected)) newIssues.push('repair-target-changed');
  if (plan.expectations.some(ok=>!ok())) newIssues.push('approved-semantics-not-retained');
  const open=route?.container && shown(route.container);
  if (controls.some(({node,role,name:initialName,visible,inside})=>{
    if (open && !inside) return !node.isConnected || node.matches(':disabled');
    return !node.isConnected || !focusable(node) || getRole(node)!==role || initialName && !namingTargets.has(node) && name(node)!==initialName || visible && !shown(node) && !(route?.container && inside && !open);
  })) newIssues.push('controls-regressed');
  let target;
  if (route?.field) {
    const {field,label,error}=route;
    target=before.task.field;
    checkpoints['field-name']=!!name(field) && (!label || name(field)===text(label));
    checkpoints['error-focus']=proof.invalidKeyboard===true && proof.errorFocus===true;
    if (error) {
      checkpoints['error-description']=proof.invalidKeyboard===true && proof.errorDescription===true;
      checkpoints['invalid-state']=proof.invalidKeyboard===true && proof.invalidState===true;
    }
    if (proof.validSubmit && (!field.validity.valid || !formClear(field,error) || !shown(status) || getRole(status)!=='status')) newIssues.push('valid-result-regressed');
    if (proof.nativeSubmission) newIssues.push('native-form-submission-observed');
    result.task={invalidKeyboard:proof.invalidKeyboard===true,invalidNotSubmitted:proof.invalidNotSubmitted===true,
      trustedCorrection:proof.trustedCorrection===true,validSubmit:proof.validSubmit===true};
  } else if (route?.container) {
    const {container,title}=route;
    target=before.task.container;
    checkpoints['dialog-name']=!!text(title) && name(container)===text(title);
    checkpoints['dialog-entry']=proof.entry===true;
    checkpoints['dialog-trap']=proof.wrapBackward===true && proof.wrapForward===true;
    checkpoints['dialog-return']=proof.returned===true;
    if (open && (container.getAttribute('aria-modal')!=='true' || !backgroundNodes(container,doc).every(n=>n.inert) || !container.contains(doc.activeElement))) newIssues.push('modal-containment-regressed');
    result.task={keyboardEntry:proof.entry===true,wrapForward:proof.wrapForward===true,wrapBackward:proof.wrapBackward===true,closed:!open,returnedFocus:proof.returned===true};
  }
  if (!newIssues.length) {
    result.verifiedPairs=Object.entries(checkpoints).filter(([,ok])=>ok).map(([check])=>pair(check,target));
    result.taskRecovered=!!result.task && Object.values(result.task).every(Boolean) && Object.values(checkpoints).every(Boolean);
    result.verified=result.taskRecovered;
  }
  return result;
}
