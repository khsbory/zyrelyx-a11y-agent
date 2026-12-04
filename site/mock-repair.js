import {semantic,snapshotFixture} from './collector.js';

export const responseSchema={type:'object',additionalProperties:false,required:['severity','operation','label'],properties:{
  severity:{type:'integer',minimum:1,maximum:4},operation:{const:'set-accessible-label'},
  label:{type:'string',minLength:1,maxLength:120}
}};
const key=f=>JSON.stringify([f.check,f.target]);
const error=code=>Object.assign(new Error(code),{code});
const printable=text=>typeof text==='string' && text===text.trim() && text.length>0 && text.length<=120 && !/[<>\p{C}]/u.test(text);
function parseModel(value,label) {
  if (typeof value!=='string' || value.length>1024) throw error('MODEL_SCHEMA');
  let o;
  try{o=JSON.parse(value);}catch{throw error('MODEL_SCHEMA');}
  if (!o || typeof o!=='object' || Object.keys(o).sort().join()!=='label,operation,severity' ||
      !Number.isInteger(o.severity) || o.severity<1 || o.severity>4 || o.operation!=='set-accessible-label' ||
      !printable(o.label) || o.label!==label) throw error('MODEL_SCHEMA');
  return o;
}
export async function mockProvider({label}) {
  return JSON.stringify({severity:1,operation:'set-accessible-label',label});
}
function getProposalInput(doc,row) {
  const targets=doc.querySelectorAll(row.target);
  const node=targets.length===1 ? targets[0] : null;
  if (!node || !node.matches('input:not([type="hidden"]),textarea,select') || node.hasAttribute('aria-label') || node.hasAttribute('aria-labelledby')) return null;
  const prev=node.previousElementSibling;
  const label=prev?.textContent.replace(/\s+/g,' ').trim();
  if (!prev?.matches('span,label') || !prev.checkVisibility({visibilityProperty:true}) || !printable(label)) return null;
  return {node,label};
}
async function boundedRequest(provider,label,timeout) {
  const ab=new AbortController(); let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(()=>provider({label,signal:ab.signal})),
      new Promise((_,reject)=>{timer=setTimeout(()=>{ab.abort();reject(error('MODEL_TIMEOUT'));},timeout);})
    ]);
  } finally { clearTimeout(timer); }
}
export async function runMockRepair(doc,{provider=mockProvider,timeout=1800}={}) {
  const baseline=await snapshotFixture(doc);
  const result={mode:'MOCK',benchmarkEligible:false,initial:baseline.findings,results:[],after:null};
  const row=baseline.findings.find(f=>f.check==='field-name');
  if(!row) return {...result,after:baseline.findings};
  const proposal=getProposalInput(doc,row);
  if(!proposal) return {...result,results:[{check:row.check,target:row.target,status:'unsupported',code:'NO_VISIBLE_LABEL_HINT'}],after:baseline.findings};
  let decision; const errors=[];
  for(let i=0;i<2;i++) {
    try { decision=parseModel(await boundedRequest(provider,proposal.label,timeout),proposal.label); break; }
    catch(e){const code=e?.status===429?'MODEL_RATE_LIMIT':['MODEL_SCHEMA','MODEL_TIMEOUT'].includes(e?.code)?e.code:'MODEL_ERROR'; errors.push(code); if(code==='MODEL_ERROR')break;}
  }
  const entry={check:row.check,target:row.target,mode:'MOCK',errors};
  if(!decision) return {...result,results:[{...entry,status:'unverified',mode:'RULE_BASED',severity:1,code:errors.at(-1)}],after:baseline.findings};
  const {node}=proposal;
  const nameBefore=semantic(node).name;
  if(!node.isConnected || nameBefore || node.hasAttribute('aria-label') || node.hasAttribute('aria-labelledby')) return {...result,results:[{...entry,status:'unverified',code:'TARGET_CHANGED'}],after:baseline.findings};
  const patch={attribute:'aria-label',previous:null,newValue:decision.label};
  node.setAttribute(patch.attribute,patch.newValue);
  try {
    const after=await snapshotFixture(doc);
    const nameAfter=semantic(node).name;
    const baselineKeys=new Set(baseline.findings.map(key));
    const regressions=after.findings.filter(f=>!baselineKeys.has(key(f)));
    const sameTarget=node.isConnected && doc.querySelectorAll(row.target).length===1 && doc.querySelector(row.target)===node;
    const verified=sameTarget && nameAfter===decision.label && semantic(node).visible && !after.findings.some(f=>key(f)===key(row)) && !regressions.length;
    const entryWithAttempt={...entry,status:verified?'verified':'unverified',severity:decision.severity,patch,nameBefore,nameAfter,regressions};
    if(verified) return {...result,results:[entryWithAttempt],after:after.findings};
    node.removeAttribute(patch.attribute);
    const final=await snapshotFixture(doc).catch(()=>null);
    return {...result,results:[{...entryWithAttempt,rollback:true,finalName:semantic(node).name}],attemptedAfter:after.findings,after:final?.findings??null};
  } catch {
    node.removeAttribute(patch.attribute);
    return {...result,results:[{...entry,status:'unverified',severity:decision.severity,code:'RESCAN_ERROR'}]};
  }
}
