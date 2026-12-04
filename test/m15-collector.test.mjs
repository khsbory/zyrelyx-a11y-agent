import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {after, before, test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {serve, shellPath} from '../scripts/local.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const req = createRequire(import.meta.url);
let browser, host, dependencies;
before(async () => {
  const bundle = await build({stdin:{contents:'export * from "dom-accessibility-api";',resolveDir:root},
    bundle:true, format:'esm', write:false});
  dependencies = new Map([['dom-accessibility.js',bundle.outputFiles[0].text],
    ['axe.min.js',await readFile(req.resolve('axe-core/axe.min.js'),'utf8')]]);
  host = await serve({dist:fileURLToPath(new URL('../site/',import.meta.url))});
  browser = await chromium.launch({headless:true});
});
after(async () => { try { await browser?.close(); } finally { await host?.close(); } });

async function fixture(body, fn) {
  const page = await browser.newPage();
  try {
    // Serve the source collector via the project's allowlist; load only the two
    // generated dependencies in memory so this test never overwrites shared dist.
    for (const [path, js] of dependencies) await page.route(host.url + path, route =>
      route.fulfill({contentType:'text/javascript',body:js}));
    await page.goto(new URL(shellPath,host.url).href);
    await page.setContent(`<!doctype html><html lang="en"><title>Synthetic checks</title><body><main>${body}</main>`);
    await page.evaluate(async url => { window.collector = await import(url); },host.url + 'collector.js');
    return await fn(page);
  } finally { await page.close(); }
}

async function probe(page, selector) {
  await page.evaluate(selector => { window.probe = collector.beginProbe(document,selector); }, selector);
  await page.locator(selector).click();
  return page.evaluate(() => window.probe.end());
}
const keys = result => result.findings.map(({check,target}) => `${check}:${target}`).sort();

test('probes declared Tab stops and infers adjacent disclosure state without IDs', async () => {
  await fixture(`<div id="trigger" tabindex="0" onclick="this.nextElementSibling.hidden=false">Details</div>
    <section hidden><p>A bit of additional context.</p></section><span id="no" tabindex="-1">No stop</span>
    <span id="bad" tabindex="banana">Not a declared stop</span><div id="missing" contenteditable>Not an action</div>`, async page => {
    const targets = await page.evaluate(() => collector.actionTargets(document));
    const result = await probe(page,'#trigger');
    assert.deepEqual({targets,findings:keys(result),custom:result.evidence.customButton},
      {targets:['#trigger'],findings:['expanded-state:#trigger'],custom:true});
  });
});

test('accepts accurate aria-expanded on a controlled remote panel', async () => {
  await fixture(`<section id="panel" hidden>Extra reading</section><hr>
    <button id="trigger" aria-controls="panel" aria-expanded="false"
     onclick="panel.hidden=false;this.setAttribute('aria-expanded','true')">Read details</button>`, async page => {
    assert.deepEqual(keys(await probe(page,'#trigger')),[]);
  });
});

test('flags local class and reversible text signals, not a one-shot completion or filter', async () => {
  await fixture(`<button id="classToggle" onclick="this.classList.toggle('is-active')">Pin layout</button>
    <button id="textToggle" aria-pressed="false" onclick="this.textContent='Unmute audio'">Mute audio</button>
    <button id="save" onclick="this.textContent='Saved'">Save</button>
    <button id="filter" onclick="this.classList.toggle('active'); count.textContent='18'">Filter</button>
    <p>Matching results: <span id="count">21</span></p>`, async page => {
    for (const [id,expected] of [['classToggle',['pressed-state:#classToggle']],['textToggle',['pressed-state:#textToggle']],
      ['save',[]],['filter',['status-live:#count']]]) assert.deepEqual(keys(await probe(page,`#${id}`)),expected,id);
  });
});

test('exposes an inferred overlay for close and return-focus probes', async () => {
  await fixture(`<button id="launch" onclick="layer.hidden=false">Launch</button>
    <div id="layer" style="position:fixed;inset:2rem;background:#fff" hidden>
      <h2>Choose a time</h2><button id="dismiss" onclick="layer.hidden=true">Close</button></div>`, async page => {
    const result = await probe(page,'#launch');
    assert.deepEqual(keys(result),['dialog-entry:#layer','dialog-name:#layer']);
    assert.equal(result.openedDialog,'#layer');
    assert.deepEqual(result.dialog,{target:'#layer',tabStops:['#dismiss'],closeControls:['#dismiss']});
    assert.deepEqual(await page.evaluate(() => collector.getDialogState(document,'#layer')),result.dialog);
    await page.locator('#dismiss').click();
    assert.equal(await page.evaluate(() => collector.getDialogState(document,'#layer')),null);
  });
});

test('reports ordinary changed text unless a live region was ready', async () => {
  await fixture(`<button id="run" onclick="plain.textContent='Ready to review';live.textContent='Available now'">Run</button>
    <p id="plain">Waiting</p><p id="live" role="status">In queue</p>`, async page => {
    assert.deepEqual(keys(await probe(page,'#run')),['status-live:#plain']);
  });
});

test('reports unnamed and icon-only controls separately from ambiguous labels', async () => {
  await fixture(`<button id="icon">×</button><a id="blank" href="/example"><svg aria-hidden="true"></svg></a>
    <button id="ambiguous">More</button><button id="named" aria-label="Close options">×</button>`, async page => {
    assert.deepEqual(keys(await page.evaluate(() => collector.snapshotFixture(document))),
      ['control-name:#blank','control-name:#icon','meaningless-name:#ambiguous']);
  });
});

test('finds a styled, unassociated custom error without error words', async () => {
  await fixture(`<form novalidate onsubmit="event.preventDefault(); address.classList.add('flag'); pitch.hidden=false">
    <style>.flag {border:2px solid #a00}</style><div><label for="address">Address</label>
    <input id="address"><p id="pitch" hidden style="color:#a00">Try a different value.</p></div>
    <button id="submit">Send</button></form>`, async page => {
    assert.deepEqual(keys(await probe(page,'#submit')),
      ['error-description:#address','error-focus:#address','invalid-state:#address']);
  });
});

test('leaves successful changed text to the live rule, not form checks', async () => {
  await fixture(`<form onsubmit="event.preventDefault(); done.textContent='Request received'">
    <label>Address <input required value="Sample"></label><p id="done" class="message">In progress</p>
    <button id="submit">Send</button></form>`, async page => {
    assert.deepEqual(keys(await probe(page,'#submit')),['status-live:#done']);
  });
});

test('does not require a custom error on native constraint validation', async () => {
  await fixture(`<form><label>Address <input id="address" required></label><button id="submit">Send</button></form>`, async page => {
    const result = await probe(page,'#submit');
    assert.deepEqual(keys(result),[]);
    assert.deepEqual(result.evidence.form.invalidEvents,[{target:'#address',prevented:false}]);
  });
});

test('does not treat native disclosure content as an announcement', async () => {
  await fixture(`<details><summary id="summary">Read notes</summary><p>Some notes</p></details>
    <button id="show" popovertarget="hint">Show hint</button><div popover id="hint"><p>Some hints</p></div>`, async page => {
    assert.deepEqual(keys(await probe(page,'#summary')),[]);
    assert.deepEqual(keys(await probe(page,'#show')),[]);
  });
});

test('the explicitly repaired control has no generic findings across its behaviors', async () => {
  const [markup,script] = await Promise.all(['control.html','fixture.js'].map(file =>
    readFile(new URL(`../fixtures/${file}`,import.meta.url),'utf8')));
  await fixture('',async page => {
    await page.setContent(markup.replace(/<script[^>]*><\/script>/,''));
    await page.addScriptTag({content:script});
    for (const id of ['send','open-dialog','close-dialog','account-menu','filter','bold','save','connect','upload','cart']) {
      assert.deepEqual(keys(await probe(page,`#${id}`)),[],id);
    }
  });
});
