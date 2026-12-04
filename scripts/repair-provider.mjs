import { mkdir, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openAIProvider } from '../agent/core.mjs';
import { repairInstructions, repairSchema } from './repair.mjs';

// Share the analyzer's on-disk slot protocol with agent/local-provider.mjs.
// Exclusive creation shares one cap even across independent eval processes.
async function reserveLocalSlot(cacheRoot,cap) {
  const day=new Date().toISOString().slice(0,10);
  const directory=resolve(cacheRoot,'fixproof-model-budget',day);
  await mkdir(directory,{recursive:true});
  for(let slot=1;slot<=cap;slot++) {
    try {
      const handle=await open(resolve(directory,`${slot}.slot`),'wx');
      await handle.close();
      return true;
    } catch(error) {
      if(error.code!=='EEXIST')throw error;
    }
  }
  return false;
}

export function localRepairProvider(cacheRoot,env=process.env,onResponse,fetcher=globalThis.fetch) {
  return openAIProvider({env,onResponse,reserve:cap=>reserveLocalSlot(cacheRoot,cap),
    fetcher:(url,options)=>{
      // Core owns credentials, transport limits, reservation ordering and
      // response receipts. Replace only its hypothesis-specific wire fields.
      const request=JSON.parse(options.body);
      request.response_format={type:'json_schema',json_schema:{name:'fixproof_repair',strict:true,schema:repairSchema}};
      const {evidence}=JSON.parse(request.messages.find(row=>row.role==='user').content);
      request.messages=[{role:'system',content:repairInstructions},{role:'user',content:JSON.stringify(evidence)}];
      return fetcher(url,{...options,body:JSON.stringify(request)});
    }});
}
