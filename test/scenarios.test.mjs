import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { serve } from '../scripts/local.mjs';

test('real Chromium behavior matches preregistered defects and clean control', async () => {
  const server=await serve();
  try {
    const browser=await chromium.launch();
    try {
      const page=await browser.newPage();
      await page.goto(server.url);
      await page.frameLocator('#fixture').locator('#email').waitFor({timeout:3000});
      const driver=await import('../scripts/scenarios.mjs').catch(e=>{
        if(e.code==='ERR_MODULE_NOT_FOUND' && e.url?.endsWith('/scripts/scenarios.mjs')) return {};
        throw e;
      });
      assert.equal(typeof driver.runFixture,'function','loaded browser needs an interaction collector');
      const manifest=JSON.parse(await readFile('manifest.json','utf8'));
      for(const [key,{defects}] of Object.entries(manifest.pages)) {
        const result=await driver.runFixture(page,server.url,key);
        assert.deepEqual(result.findings.map(f=>f.check).sort(),Object.keys(defects).sort(),key);
        assert.ok(result.observations.length>0,key);
        if(key==='modal') assert.equal(result.observations.find(o=>o.action==='Tab from last control').focused,'after-dialog');
        if(key==='control') assert.equal(result.observations.find(o=>o.action==='Tab from last control').focused,'first-dialog');
      }
    } finally {await browser.close();}
  } finally {await server.close();}
});
