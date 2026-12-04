import {computeAccessibleName,computeAccessibleDescription,getRole} from './dom-accessibility.js';
export function semantic(element) {
  if (!element) return null;
  const visible = element.checkVisibility({checkVisibilityCSS:true});
  const role = getRole(element);
  return {name:computeAccessibleName(element),description:computeAccessibleDescription(element),role,visible,
    text:element.textContent.trim(),expanded:element.getAttribute('aria-expanded'),pressed:element.getAttribute('aria-pressed'),
    invalid:element.getAttribute('aria-invalid'),live:element.getAttribute('aria-live') ?? ({status:'polite',alert:'assertive'}[role] ?? null)};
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
  const elements=Object.fromEntries([...doc.querySelectorAll('[id]')].map(e=>['#'+e.id,semantic(e)]));
  const findings=[];
  if (elements['#email'] && !elements['#email'].name) findings.push(finding('field-name','#email',elements['#email']));
  if (elements['#account-menu'] && /^(?:menu|button|click here)?$/i.test(elements['#account-menu'].name)) findings.push(finding('meaningless-name','#account-menu',elements['#account-menu']));
  return {findings,axe,elements,focus:doc.activeElement?.id || null};
}
