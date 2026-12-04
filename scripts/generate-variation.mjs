import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localPath } from './local.mjs';
import { developmentFile, digest, loadScorer } from './score.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
// Generates a development sensitivity check, not a new held-out benchmark.
// Different labels and selectors can change stochastic model results; compare
// the actual recorded runs rather than assuming equal scores.
// Only this development-source transformer knows the original wording. The
// evaluator, repair runtime and model schema do not depend on this dictionary.
const words=new Map(Object.entries({
  'FixProof form fixture':'Message desk exercise','FixProof modal fixture':'Reading tools exercise',
  'FixProof controls fixture':'Workspace shortcuts exercise','FixProof alerts fixture':'Activity updates exercise',
  'FixProof control fixture':'Accessible workspace exercise','Contact form':'Message details','Email address':'Reply mailbox',
  'Enter a valid email address.':'Supply a complete mailbox address.','Send':'Submit message','Dialog flow':'Reading tools',
  'Open preferences':'Open reading tools','Preferences':'Reader display options','Edit settings':'Adjust layout',
  'Close preferences':'Dismiss reading tools','Continue outside dialog':'Resume reading','Interactive controls':'Workspace tools',
  'Menu':'More','Account menu':'Profile actions','Profile':'Your account','Filter results':'Narrow the list',
  'All items':'Entire collection','Bold preview':'Toggle heavy lettering','Preview text':'Sample paragraph',
  'Announcements':'Activity messages','Save settings':'Keep choices','Connect':'Start connection','Upload demo file':'Add practice file',
  'Ready':'Waiting','Add to cart':'Place in basket','Filtered items':'Narrowed collection','Settings saved':'Choices saved',
  'Could not connect':'Connection unsuccessful','Upload complete':'Practice file added','Item added':'Basket updated',
}));
const reword=value=>words.get(value.trim())===undefined ? value : value.replace(value.trim(),words.get(value.trim()));
const inside=(parent,path)=>{const delta=relative(parent,path);return delta===''||(!isAbsolute(delta)&&delta!=='..'&&!delta.startsWith(`..${sep}`));};

export async function generateVariation(destination,seed='reworded-v1') {
  if(!destination||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(seed)||/^[\\/]{2}/.test(destination)) throw new Error('USAGE: node scripts/generate-variation.mjs DESTINATION [SEED]');
  const stage=resolve(await localPath(dirname(destination)),basename(destination));
  if(inside(root,stage)) throw new Error('VARIATION_OUTSIDE_WORKTREE_REQUIRED');
  const sourceManifest=resolve(root,developmentFile);
  const {plan,manifestSha256}=await loadScorer({cwd:root,manifestPath:sourceManifest,development:true});
  const paths=[sourceManifest,resolve(root,'fixtures','fixture.js'),...plan.map(({fixture})=>resolve(root,'fixtures',fixture))];
  const source=new Map(await Promise.all([...new Set(paths)].map(async path=>[path,await readFile(path)])));
  if(digest(source.get(sourceManifest))!==manifestSha256)throw new Error('DEVELOPMENT_MANIFEST_CHANGED');
  const manifest=JSON.parse(source.get(sourceManifest).toString('utf8'));
  const nonce=digest(seed).slice(0,10);
  const ids=new Map();
  const renamed=id=>{
    if(!ids.has(id)) ids.set(id,`v-${nonce}-${ids.size+1}`);
    return ids.get(id);
  };
  const script=`behavior-${nonce}.js`;
  const documents=new Map();
  const pages=Object.fromEntries(plan.map(({key,fixture},index)=>{
    const filename=`case-${nonce}-${index+1}.html`;
    const markup=source.get(resolve(root,'fixtures',fixture)).toString('utf8');
    const output=markup
      .replace(/\b(id|for|aria-labelledby|aria-describedby|aria-errormessage|aria-controls|href|src)="([^"]*)"/g,(whole,attr,value)=>{
        if(attr==='src') return value==='fixture.js' ? `src="${script}"` : whole;
        if(attr==='href') return value.startsWith('#') ? `href="#${renamed(value.slice(1))}"` : whole;
        return `${attr}="${value.split(/\s+/).map(renamed).join(' ')}"`;
      })
      .replace(/>([^<>]+)</g,(_,text)=>`>${reword(text)}<`);
    documents.set(filename,output);
    const spec=manifest.pages[key];
    const targets=rows=>rows?.map(({target,...row})=>{
      if(!/^#[a-zA-Z0-9_-]+$/.test(target)||!ids.has(target.slice(1)))throw new Error('UNMAPPED_DEVELOPMENT_TARGET');
      return {...row,target:`#${ids.get(target.slice(1))}`};
    });
    return [`variant-${nonce}-${index+1}`,{fixture:filename,defects:targets(spec.defects),...(spec.axeMap ? {axeMap:targets(spec.axeMap)} : {})}];
  }));
  const originalScript=source.get(resolve(root,'fixtures','fixture.js')).toString('utf8');
  const modifiedScript=originalScript
    .replace(/(\b(?:get|on)\('|setAttribute\('aria-(?:controls|describedby|labelledby|errormessage)',\s*')([^'\r\n]+)'/g,(_,start,value)=>`${start}${renamed(value)}'`)
    .replace(/'([^'\r\n]*)'/g,(_,value)=>`'${reword(value)}'`);
  const fixtureDirectory=resolve(stage,'fixtures');
  const manifestPath=resolve(stage,'manifest.json');
  await mkdir(stage); // exclusive; never replace an existing run or frozen input
  await mkdir(fixtureDirectory);
  await Promise.all([...documents,[script,modifiedScript]].map(([file,text])=>writeFile(resolve(fixtureDirectory,file),text,{flag:'wx'})));
  await writeFile(manifestPath,JSON.stringify({version:2,scope:'Reworded development variation; not held-out evidence.',pages},null,2)+'\n',{flag:'wx'});
  for(const [path,bytes] of source) if(!bytes.equals(await readFile(path))) throw new Error('DEVELOPMENT_SOURCE_CHANGED');
  return {fixtures:fixtureDirectory,manifest:manifestPath,sourceSha256:Object.fromEntries([...source].map(([path,bytes])=>[relative(root,path).split(sep).join('/'),digest(bytes)]))};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length>4) throw new Error('USAGE: node scripts/generate-variation.mjs DESTINATION [SEED]');
  await generateVariation(process.argv[2],process.argv[3]).then(result=>console.log(JSON.stringify(result)),error=>{console.error(error.message);process.exitCode=1;});
}
