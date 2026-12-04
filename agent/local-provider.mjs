import {mkdir,open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {openAIProvider} from './core.mjs';

export function localProvider(cacheRoot,env=process.env,onResponse) {
  return openAIProvider({env,onResponse,reserve:async cap=>{
    const day=new Date().toISOString().slice(0,10);
    const folder=resolve(cacheRoot,'fixproof-model-budget',day);
    await mkdir(folder,{recursive:true});
    // A charged slot is never released, even when transport/response is ambiguous.
    for(let i=1;i<=cap;i++){
      try{const handle=await open(resolve(folder,`${i}.slot`),'wx'); await handle.close(); return true;}
      catch(e){if(e.code!=='EEXIST')throw e;}
    }
    return false;
  }});
}
