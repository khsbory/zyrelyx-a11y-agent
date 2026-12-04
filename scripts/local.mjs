import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
const pages = ['form','modal','controls','alerts','control'];
const assets = new Set(['index.html','site.js','live-preview.js','live-repair-recording.json','mock-repair.js','dev-repair.js','generic-repair.js','collector.js','dom-accessibility.js','axe.min.js','fixtures/fixture.js','fixtures/proof-form.html','fixtures/proof-form.js',...pages.map(p => `fixtures/${p}.html`)]);
const types = new Map(Object.entries({
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg',
  '.gif':'image/gif', '.webp':'image/webp', '.avif':'image/avif', '.ico':'image/x-icon', '.woff':'font/woff', '.woff2':'font/woff2',
}));
const device = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
export function safeAssetPath(path) {
  return typeof path==='string' && path.length<=512 && path.split('/').every(part=>
    /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part) && !part.endsWith('.') && !device.test(part));
}
export function safeFixturePath(path) {
  return safeAssetPath(path) && extname(path)==='.html';
}
export const externalPrefix='/__fixtures/';
export const shellPath='/__bench__/';
export const assetExtension=path=>types.has(extname(path)) && extname(path)!=='.html';
const repairAssets=new Set(['/dev-repair.js','/generic-repair.js','/collector.js','/dom-accessibility.js','/axe.min.js']);
const assetKinds=new Set(['script','stylesheet','image','font']);
export async function openRepairFixture({browser,base,fixture,external}) {
  const url=new URL(base);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.href!==base||url.username||url.password||
      url.pathname!=='/'||url.search||url.hash) throw new Error('LOOPBACK_LEASE_REQUIRED');
  if(!safeFixturePath(fixture)) throw new Error('UNSAFE_FIXTURE_PATH');
  const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
  try {
    context.setDefaultTimeout(3000);
    await context.routeWebSocket('**/*',socket=>socket.close());
    const page=await context.newPage();
    const shellUrl=url.origin+shellPath;
    const path=(external?externalPrefix:'/fixtures/')+fixture;
    const fixtureUrl=url.origin+path;
    const nearby=path.slice(0,path.lastIndexOf('/')+1);
    let frame,shellPending=true,fixturePending=true;
    await context.route('**/*',route=>{
      const request=route.request(),target=new URL(request.url());
      if(request.method()!=='GET'||target.origin!==url.origin||target.search) return route.abort();
      if(request.isNavigationRequest()){
        if(shellPending&&target.href===shellUrl&&request.frame()===page.mainFrame()){
          shellPending=false;
          return route.continue();
        }
        if(fixturePending&&target.href===fixtureUrl&&frame&&request.frame()===frame){
          fixturePending=false;
          return route.continue();
        }
        return route.abort();
      }
      const local=target.pathname.slice(nearby.length);
      return assetKinds.has(request.resourceType())&&(repairAssets.has(target.pathname)||
        (target.pathname.startsWith(nearby)&&safeAssetPath(local)&&assetExtension(local))) ? route.continue() : route.abort();
    });
    if(!(await page.goto(shellUrl))?.ok()) throw new Error('HARNESS_LOAD_FAILED');
    frame=await (await page.locator('iframe').elementHandle()).contentFrame();
    if(!(await frame.goto(fixtureUrl))?.ok()||frame.url()!==fixtureUrl) throw new Error('FIXTURE_LOAD_FAILED');
    await frame.addScriptTag({url:url.origin+'/axe.min.js'});
    return {page,frame,close:()=>context.close()};
  } catch(error) { await context.close(); throw error; }
}
const shell='<!doctype html><meta charset="utf-8"><title>Evaluation harness</title><iframe title="Local fixture" sandbox="allow-scripts allow-same-origin" style="width:100%;height:95vh;border:0"></iframe>';
const csp="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; sandbox allow-scripts allow-same-origin";
const limit=8*1024*1024;
async function noLinks(root,path) {
  let cursor=root,info;
  for (const part of path.split(sep).filter(Boolean)) {
    cursor=resolve(cursor,part);
    info=await lstat(cursor);
    if (info.isSymbolicLink()) throw new Error('ASSET_SYMLINK_DENIED');
  }
  return info??lstat(root);
}
export async function localPath(path) {
  if (/^[\\/]{2}/.test(path) || (process.platform==='win32' ? /^(?:[a-z]:[^\\/]|[a-z][a-z0-9+.-]+:)/i.test(path) : /^[a-z][a-z0-9+.-]*:/i.test(path))) throw new Error('LOCAL_PATH_REQUIRED');
  const absolute=resolve(path);
  const {root}=parse(absolute);
  if (process.platform==='win32' && !/^[a-z]:\\$/i.test(root)) throw new Error('LOCAL_PATH_REQUIRED');
  await noLinks(root,absolute.slice(root.length));
  return absolute;
}
export async function serve({fixtures, documents=[], dist='dist'}={}) {
  const root=fixtures===undefined ? null : await realpath(await localPath(fixtures));
  if (root!==null && !(await stat(root)).isDirectory()) throw new Error('FIXTURES_NOT_DIRECTORY');
  if (!documents.every(safeFixturePath)) throw new Error('UNSAFE_FIXTURE_PATH');
  const allowed=new Set(documents);
  const nearby=documents.map(file=>file.slice(0,file.lastIndexOf('/')+1));
  const externalSha256=new Map();
  async function externalFile(path) {
    if (!safeAssetPath(path) || !(allowed.has(path) || (assetExtension(path) && nearby.some(dir=>path.startsWith(dir))))) throw new Error('ASSET_DENIED');
    const candidate=resolve(root,path);
    await noLinks(root,path.split('/').join(sep));
    const file=await realpath(candidate);
    const within=relative(root,file);
    if (!within || within==='..' || within.startsWith(`..${sep}`) || isAbsolute(within)) throw new Error('ASSET_OUTSIDE_ROOT');
    const normalized=within.split(sep).join('/');
    // Do not serve aliases (including junctions) to a different pathname.
    if (!safeAssetPath(normalized) || normalized!==path) throw new Error('ASSET_ALIAS');
    const info=await stat(file);
    if (!info.isFile() || info.size>limit) throw new Error('ASSET_NOT_REGULAR_OR_TOO_LARGE');
    const data=await readFile(file);
    if (data.length>limit) throw new Error('ASSET_TOO_LARGE');
    const hash=createHash('sha256').update(data).digest('hex');
    if (externalSha256.has(path) && externalSha256.get(path)!==hash) throw new Error('ASSET_CHANGED_DURING_RUN');
    externalSha256.set(path,hash);
    return data;
  }
  if (root!==null) for (const path of allowed) await externalFile(path);
  const server = createServer(async (req, res) => {
    const path=req.url;
    if (req.method!=='GET') { res.writeHead(404).end(); return; }
    if (path===shellPath) {
      res.writeHead(200,{'content-type':types.get('.html'),'cache-control':'no-store'}).end(shell);
      return;
    }
    const external=root!==null && path.startsWith(externalPrefix);
    const file=external ? path.slice(externalPrefix.length) : path==='/' ? 'index.html' : path.slice(1);
    if (!external && !assets.has(file)) { res.writeHead(404).end(); return; }
    try {
      const data=external ? await externalFile(file) : await readFile(resolve(dist,file));
      const headers={'content-type':types.get(extname(file)),'cache-control':'no-store','x-content-type-options':'nosniff'};
      if (file.endsWith('.html') && external) headers['content-security-policy']=csp;
      res.writeHead(200,headers).end(data);
    } catch { res.writeHead(404).end(); }
  });
  server.on('connect',(_req,socket)=>socket.destroy());
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  return { url:`http://127.0.0.1:${server.address().port}/`, externalSha256,
    verifySources:async()=>{ for(const path of externalSha256.keys()) await externalFile(path); },
    close: () => new Promise((resolve,reject) => server.close(err => err ? reject(err) : resolve())) };
}
