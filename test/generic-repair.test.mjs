import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { parseRepairRequest } from '../agent/repair-transport.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
let browser, source;
test.before(async () => {
  const repair = existsSync(new URL('../site/generic-repair.js', import.meta.url));
  const bundle = await build({
    stdin: { contents: 'export * from "./site/collector.js";' +
      (repair ? 'export * from "./site/generic-repair.js";' : ''), resolveDir: root },
    bundle: true, write: false, format: 'esm',
    plugins: [{ name: 'dependency-alias', setup(builder) {
      builder.onResolve({ filter: /^\.\/dom-accessibility\.js$/ }, () => ({ path: require.resolve('dom-accessibility-api') }));
    } }],
  });
  source = bundle.outputFiles[0].text;
  browser = await chromium.launch();
});
test.after(async () => browser?.close());

async function pageFor(markup, fn) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  try {
    await page.route('**/*', route => route.abort());
    await page.setContent(`<!doctype html><html lang="en"><main>${markup}</main>`);
    await page.addScriptTag({ type: 'module', content: source.replace(/export \{([^}]+)\};\s*$/, 'window.api = {$1};') });
    await page.waitForFunction(() => Boolean(window.api));
    await fn(page);
  } finally { await page.close(); }
}

async function probe(page, action, target, grounds, useSynthetic = false) {
  if (action !== 'pointer') await page.locator(target).focus();
  await page.evaluate(({ action, target, grounds }) => {
    window.probe = api.beginGenericRepairProbe?.(document, target, action, grounds) ?? api.beginProbe(document, target);
  }, { action, target, grounds });
  if (useSynthetic) await page.locator(target).dispatchEvent('keydown', { key: 'Enter' });
  else if (action === 'pointer') await page.locator(target).click();
  else await page.keyboard.press(action);
  return page.evaluate(({ action, target }) => ({ ...window.probe.end(), action, target }), { action, target });
}

const ground = (page, finding, observations) => page.evaluate(({ finding, observations }) =>
  api.collectGenericRepair?.(document, { finding, observations }) ?? { findings: [], nodes: [], reason: 'not-implemented' }, { finding, observations });
const proposal = (op, target, related = null, value = null) => ({ operations: [{ op, target, related, value }] });
const prepare = (page, grounds, proposal) => page.evaluate(({ grounds, proposal }) => {
  window.edit = api.prepareGenericRepair(document, proposal, grounds);
  return window.edit.diff;
}, { grounds, proposal });
const apply = page => page.evaluate(() => { window.edit.apply(); });
const rollback = page => page.evaluate(() => { window.edit.rollback(); });
const verify = (page, grounds, after, before) => page.evaluate(({ grounds, after, before }) =>
  api.checkGenericRepair(document, grounds, { after, before }), { grounds, after, before });

for (const [button, panel, name] of [['open', 'shelf', 'Show tools'], ['open:later', 'drawer2', 'Inspect catalog']]) {
  test(`expansion positively mirrors the actual panel for ${button}`, async () => {
    const target = '#' + button.replace(':', '\\:');
    const markup = `<button id="${button}" aria-controls="${panel}">${name}</button><section id="${panel}" hidden><p>Options</p></section>
      <section id="unrelated">Another section</section><script>document.querySelector('button').onclick=()=>{
        const panel=document.querySelector('section'); panel.hidden=!panel.hidden;
      };</script>`;
    let baseline;
    await pageFor(markup, async page => { baseline = await probe(page, 'pointer', target); });
    const finding = baseline.findings.find(row => row.check === 'expanded-state');
    assert.ok(finding, 'fixture has a real expanded-state failure');
    await pageFor(markup, async page => {
      const grounds = await ground(page, finding, [baseline]);
      assert.equal(grounds.reason, undefined, 'find the exact observed panel');
      assert.deepEqual(parseRepairRequest({ kind:'generic', evidence:{ nodes:grounds.nodes,
        findings:grounds.findings.map(({ check,target }) => ({ check,target })) }, task:grounds.task }).evidence.findings, [{check:'expanded-state',target}]);
      await assert.rejects(prepare(page, grounds, proposal('setExpanded', '#unknown', '#' + panel)), /GENERIC/);
      await assert.rejects(prepare(page, grounds, proposal('setExpanded', target, '#unrelated')), /GENERIC/);
      assert.equal(await page.locator(target).getAttribute('aria-expanded'), null);
      assert.equal(await page.locator('#unrelated').getAttribute('aria-expanded'), null);
      assert.ok((await prepare(page, grounds, proposal('setExpanded', target, '#' + panel))).length);
      await apply(page);
      assert.equal(await page.locator(target).getAttribute('aria-expanded'), 'false');
      assert.equal((await verify(page, grounds, [])).verified, false);
      const after = await probe(page, 'pointer', target, grounds);
      assert.equal(await page.locator(target).getAttribute('aria-expanded'), 'true');
      assert.deepEqual(await verify(page, grounds, [after], baseline), {verified:true,taskRecovered:'n/a',verifiedPairs:[{check:'expanded-state',target}]});
      await rollback(page);
      assert.equal(await page.locator(target).getAttribute('aria-expanded'), null);
      await page.locator(target).click();
      assert.equal(await page.locator(target).getAttribute('aria-expanded'), null);
    });
  });
}

for (const [check, hidden] of [['status-live',''], ['status-hidden','role="status" hidden'], ['status-hidden','role="status" aria-hidden="true"']]) {
  test(`${check} exposes the same text with a pre-existing live policy (${hidden || 'plain'})`, async () => {
    const markup = `<button id="run">Run task</button><p id="report" ${hidden}></p>
      <script>document.querySelector('button').onclick=()=>document.querySelector('p').textContent='Complete';</script>`;
    let baseline;
    await pageFor(markup, async page => { baseline = await probe(page,'pointer','#run'); });
    const finding = baseline.findings.find(row => row.check === check);
    assert.ok(finding);
    await pageFor(markup, async page => {
      const grounds = await ground(page,finding,[baseline]);
      assert.equal(grounds.reason,undefined);
      await prepare(page,grounds,proposal('makeLiveRegion','#report',null,'polite'));
      await apply(page);
      assert.equal((await verify(page,grounds,[])).verified,false);
      const after = await probe(page,'pointer','#run',grounds);
      assert.equal((await verify(page,grounds,[after],baseline)).verified,true);
      await rollback(page);
      assert.equal(await page.locator('#report').getAttribute('aria-live'),null);
      assert.equal(await page.locator('#report').getAttribute('aria-hidden'),hidden.includes('aria-hidden') ? 'true' : null);
      assert.equal(await page.locator('#report').evaluate(n => n.hidden),hidden.endsWith(' hidden'));
    });
  });
}

test('live attribute disappearing during the text update cannot verify', async () => {
  const markup = `<button id="submit-work">Run task</button><p id="announce"></p><script>
    document.querySelector('button').onclick=()=>{
      const node=document.querySelector('p');
      node.setAttribute('aria-live','off'); node.textContent='Complete'; node.setAttribute('aria-live','polite');
    };
  </script>`;
  let baseline;
  await pageFor(markup, async page => { baseline = await probe(page,'pointer','#submit-work'); });
  const finding = baseline.findings.find(row => row.check === 'status-live');
  assert.ok(finding);
  await pageFor(markup, async page => {
    const grounds = await ground(page,finding,[baseline]);
    await prepare(page,grounds,proposal('makeLiveRegion','#announce',null,'polite'));
    await apply(page);
    const after = await probe(page,'pointer','#submit-work',grounds);
    assert.equal(await page.locator('#announce').getAttribute('aria-live'),'polite');
    assert.equal((await verify(page,grounds,after,baseline)).reason,'no-exposed-update-in-pre-existing-effective-live-region');
    await rollback(page);
  });
});

for (const [key, target, output] of [['Enter','#activate','#answer'], ['Space','#renamed','#result2']]) {
  test(`trusted ${key} reproduces the original pointer effect`, async () => {
    const markup = `<span id="${target.slice(1)}" role="button" tabindex="0">Start check</span>
      <p id="${output.slice(1)}">Initial</p><script>document.querySelector('span').onclick=()=>document.querySelector('p').textContent='Checked';</script>`;
    const baselines = [];
    for (const action of ['pointer','Enter','Space']) await pageFor(markup, async page => { baselines.push(await probe(page,action,target)); });
    await pageFor(markup, async page => {
      const finding = await page.evaluate(({baselines,target}) => api.compareActivation(...baselines.slice(0,2),target), {baselines,target});
      assert.ok(finding);
      const grounds = await ground(page,finding,baselines);
      assert.equal(grounds.reason,undefined);
      await assert.rejects(prepare(page,grounds,proposal('makeKeyboardOperable',output)),/GENERIC/);
      await prepare(page,grounds,proposal('makeKeyboardOperable',target));
      await apply(page);
      const fake = await probe(page,'Enter',target,grounds,true);
      assert.equal((await verify(page,grounds,[fake])).verified,false);
      assert.equal(await page.locator(output).textContent(),'Initial');
      const after = await probe(page,key,target,grounds);
      assert.equal(await page.locator(output).textContent(),'Checked');
      assert.equal((await verify(page,grounds,[after],baselines)).verified,true);
      await page.locator(output).evaluate(n => n.textContent='Overwritten');
      assert.equal((await verify(page,grounds,[after],baselines)).verified,false);
      await rollback(page);
      await page.locator(output).evaluate(n => n.textContent='Initial');
      await page.keyboard.press(key);
      assert.equal(await page.locator(output).textContent(),'Initial');
    });
  });
}

for (const [target, related, reversible] of [['#embolden','#sample',true], ['#tone-new','#reading-new',true], ['#momentary','#sample',false]]) {
  test(`computed pressed witness ${target}: ${reversible ? 'reversal' : 'reject a one-shot effect'}`, async () => {
    const markup = `<button id="${target.slice(1)}">${target.includes('new') ? 'Emphasize selection' : 'Bold preview'}</button>
      <p id="${related.slice(1)}">Sample passage</p><script>document.querySelector('button').onclick=()=>{
        const node=document.querySelector('p'); node.style.fontWeight=${reversible ? "node.style.fontWeight ? '' : 'bold'" : "'bold'"};
      };</script>`;
    const baseline = [];
    await pageFor(markup, async page => { for (let i=0; i<2; i++) baseline.push(await probe(page,'pointer',target)); });
    await pageFor(markup, async page => {
      const finding = await page.evaluate(({ baseline,target }) => api.confirmGenericPressed?.(document,target,baseline) ?? null,{baseline,target});
      if (!reversible) {
        assert.equal(finding,null);
        assert.equal((await ground(page,{check:'pressed-state',target,observed:{}},baseline)).reason,'no-reversible-pressed-witness');
        return;
      }
      assert.equal(finding?.check,'pressed-state');
      assert.equal((await ground(page,finding,baseline.slice(0,1))).reason,'no-reversible-pressed-witness');
      const grounds = await ground(page,finding,baseline);
      assert.equal(grounds.reason,undefined);
      assert.equal(grounds.related,related);
      await prepare(page,grounds,proposal('setPressed',target,related));
      await apply(page);
      assert.equal(await page.locator(target).getAttribute('aria-pressed'),'false');
      const first = await probe(page,'pointer',target,grounds);
      assert.equal(await page.locator(target).getAttribute('aria-pressed'),'true');
      assert.equal((await verify(page,grounds,[first])).verified,false);
      const second = await probe(page,'pointer',target,grounds);
      assert.equal(await page.locator(target).getAttribute('aria-pressed'),'false');
      assert.equal((await verify(page,grounds,[first,second],baseline)).verified,true);
      await rollback(page);
      assert.equal(await page.locator(target).getAttribute('aria-pressed'),null);
    });
  });
}
