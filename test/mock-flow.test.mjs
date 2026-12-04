import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { serve } from '../scripts/local.mjs';

test('mock demo applies real DOM edit, computes an accessible name and records the rescan', async () => {
  const server=await serve();
  try {
    const browser=await chromium.launch();
    try {
      const page=await browser.newPage();
      await page.goto(server.url);
      const frame=page.frameLocator('#fixture');
      await frame.getByRole('heading',{name:'Contact form'}).waitFor();
      assert.equal(await frame.getByRole('textbox',{name:'Email address'}).count(),0);
      const run=page.getByRole('button',{name:'Run mock repair',exact:true});
      assert.equal(await run.count(),1,'M1 needs a usable mock repair button');
      await run.focus(); await page.keyboard.press('Enter');
      await page.getByRole('status').getByText('Mock repair complete.',{exact:true}).waitFor({timeout:5000});
      assert.equal(await frame.getByRole('textbox',{name:'Email address',exact:true}).count(),1);
      const json=JSON.parse(await page.locator('#results').textContent());
      assert.equal(json.mode,'MOCK'); assert.equal(json.benchmarkEligible,false);
      assert.equal(json.results[0].status,'verified');
      assert.equal(json.results[0].nameAfter,'Email address');
      assert.equal(json.results[0].severity,1);
      await page.goto(server.url);
      await page.frameLocator('#fixture').getByRole('heading',{name:'Contact form'}).waitFor();
      const failed=await page.evaluate(async()=>{
        const {runMockRepair}=await import('/mock-repair.js');
        const doc=document.querySelector('#fixture').contentDocument;
        let calls=0;
        const result=await runMockRepair(doc,{provider:async()=>{calls++; if(calls===1)throw {status:429}; return JSON.stringify({severity:9,operation:'set-accessible-label',label:'Other'});}});
        return {calls,result,named:doc.querySelector('input').hasAttribute('aria-label')};
      });
      assert.equal(failed.calls,2);
      assert.equal(failed.named,false);
      assert.deepEqual(failed.result.results[0].errors,['MODEL_RATE_LIMIT','MODEL_SCHEMA']);
      assert.equal(failed.result.results[0].mode,'RULE_BASED');
      const rolled=await page.evaluate(async()=>{
        const {runMockRepair}=await import('/mock-repair.js');
        const doc=document.querySelector('#fixture').contentDocument;
        const original=doc.querySelector('input');
        const extra=doc.createElement('input'); extra.id='unrelated-regression';
        const watcher=new MutationObserver(()=>{
          if(original.hasAttribute('aria-label')) doc.querySelector('main').append(extra);
          else extra.remove();
        });
        watcher.observe(original,{attributes:true,attributeFilter:['aria-label']});
        try {return {output:await runMockRepair(doc),stillPatched:original.hasAttribute('aria-label')};}
        finally {watcher.disconnect();}
      });
      assert.equal(rolled.output.results[0].status,'unverified');
      assert.equal(rolled.stillPatched,false);
      assert.deepEqual(rolled.output.after.map(f=>f.target),['#email']);
    } finally { await browser.close(); }
  } finally { await server.close(); }
});
