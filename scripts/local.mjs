import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const pages = ['form','modal','controls','alerts','control'];
const assets = new Set(['index.html','site.js','collector.js','dom-accessibility.js','axe.min.js','fixtures/fixture.js',...pages.map(p => `fixtures/${p}.html`)]);
export async function serve() {
  const server = createServer(async (req, res) => {
    const file = req.url === '/' ? 'index.html' : req.url.slice(1);
    if (req.method !== 'GET' || !assets.has(file)) { res.writeHead(404).end(); return; }
    try {
      const data = await readFile(`dist/${file}`);
      res.writeHead(200, {'content-type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8'}).end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  return { url:`http://127.0.0.1:${server.address().port}/`, close: () => new Promise((resolve,reject) => server.close(err => err ? reject(err) : resolve())) };
}
