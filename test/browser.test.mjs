import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { serve } from '../scripts/local.mjs';
test('same-origin contact form loads and snapshot flags an unnamed email field', async () => {
  const server = await serve();
  try {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(server.url);
      await page.frameLocator('#fixture').getByRole('heading',{name:'Contact form'}).waitFor({timeout:3000});
      assert.equal(await page.getByRole('button',{name:'Collect snapshot'}).isEnabled(),true,'loaded fixture must enable the collector');
      await page.getByRole('button',{name:'Collect snapshot'}).click();
      await page.getByRole('status').getByText('Snapshot complete.').waitFor({timeout:5000});
      const payload = JSON.parse(await page.locator('#results').textContent());
      assert.ok(payload.findings.some(f => f.check === 'field-name' && f.target === '#email'));
      assert.ok(payload.axe.some(f => f.id === 'label'));
    } finally { await browser.close(); }
  } finally { await server.close(); }
});
