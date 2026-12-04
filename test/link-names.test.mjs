import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {serve} from '../scripts/local.mjs';
test('generic naming audit catches ambiguous links and icon-only buttons',async()=>{
  const server=await serve();
  try {
    const b=await chromium.launch();
    try {
      const p=await b.newPage(); await p.goto(server.url);
      const got=await p.evaluate(async()=>{
        const {snapshotFixture}=await import('/collector.js');
        const d=document.querySelector('#fixture').contentDocument;
        const a=d.createElement('a'); a.href='#details'; a.id='generic-link'; a.textContent='More'; d.querySelector('main').append(a);
        const button=d.createElement('button'); button.textContent='⚙'; button.id='only-icon'; d.querySelector('main').append(button);
        return (await snapshotFixture(d)).findings.filter(f=>['meaningless-name','control-name'].includes(f.check)).map(f=>`${f.check}:${f.target}`).sort();
      });
      assert.deepEqual(got,['control-name:#only-icon','meaningless-name:#generic-link']);
    } finally {await b.close();}
  } finally {await server.close();}
});
