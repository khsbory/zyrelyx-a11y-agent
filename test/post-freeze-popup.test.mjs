import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { runFixture } from '../scripts/scenarios.mjs';
import { externalPrefix, shellPath } from '../scripts/local.mjs';

const require = createRequire(import.meta.url);
let browser, server, base;
const assets = new Map();
const documentFor = contents => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Workshop</title>
  <main><h1>Workshop</h1>${contents}</main></html>`;

test.before(async () => {
  const [collector, axe, dom] = await Promise.all([
    readFile(new URL('../site/collector.js', import.meta.url)),
    readFile(require.resolve('axe-core/axe.min.js')),
    build({ stdin:{ contents:'export * from "dom-accessibility-api";', resolveDir:fileURLToPath(new URL('../', import.meta.url)) },
      bundle:true, write:false, format:'esm' }),
  ]);
  assets.set('/collector.js', collector);
  assets.set('/axe.min.js', axe);
  assets.set('/dom-accessibility.js', dom.outputFiles[0].text);
  assets.set(shellPath, '<!doctype html><title>Local harness</title><iframe title="Fixture" sandbox="allow-scripts allow-same-origin" style="width:100%;height:95vh;border:0"></iframe>');
  server = createServer((req, res) => {
    if (req.method !== 'GET' || !assets.has(req.url)) return res.writeHead(404).end();
    const type = req.url.endsWith('.js') ? 'text/javascript' : 'text/html';
    res.writeHead(200, { 'content-type':type, 'cache-control':'no-store' }).end(assets.get(req.url));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
test.after(async () => {
  await browser?.close();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
});

function addFixture(key, contents) {
  const file = `${key}.html`;
  assets.set(externalPrefix + file, documentFor(contents));
  return file;
}

async function run(key, contents, inspect) {
  const fixture = addFixture(key, contents);
  const page = await browser.newPage();
  try {
    if (inspect) await inspect(page, new URL(externalPrefix + fixture, base).href);
    const result = await runFixture(page, base, key, { fixture });
    const opening = result.observations.filter(row => row.target === '#launch');
    assert.deepEqual(opening.map(row => row.action), ['pointer', 'Enter']);
    assert.ok(opening.every(row => row.evidence.changed), 'both trusted activations must open the fixture surface');
    return { opening, result };
  } finally { await page.close(); }
}

const dialogPairs = result => result.findings.filter(row => row.check.startsWith('dialog-'))
  .map(({ check, target }) => [check, target]).sort();
const menu = '<div role="menu" aria-label="View choices"><div role="menuitem" tabindex="-1">Compact view</div></div>';

for (const [kind, popup, style, hint = ''] of [
  ['menu', menu, 'position:absolute;top:7rem;left:1rem', 'menu'],
  ['listbox', '<div role="listbox" aria-label="View choices"><div role="option" aria-selected="true" tabindex="0">Compact view</div></div>', 'position:fixed;top:7rem;left:1rem', 'listbox'],
  ['untyped', '<a href="#contents">Compact view</a>', 'position:fixed;top:7rem;left:1rem'],
  ['disclosure', '<a href="#contents">Compact view</a>', 'position:absolute;top:7rem;left:1rem'],
  ['pass-through wrapper', '<a href="#contents" style="position:absolute;top:7rem;left:1rem;pointer-events:auto">Compact view</a>', 'position:fixed;inset:0;pointer-events:none', 'dialog'],
]) {
  test(`${kind} with usable background is not probed as a modal`, async () => {
    const { opening, result } = await run(kind.replaceAll(' ', '-'), `
      <button id="launch" aria-controls="surface" aria-expanded="false" ${hint ? `aria-haspopup="${hint}"` : ''}>View choices</button>
      <div id="surface" style="${style};padding:1rem" hidden>${popup}</div>
      <button id="outside" type="button">Save preferences</button>
      <script>
        const launch = document.querySelector('#launch'), surface = document.querySelector('#surface');
        launch.onclick = () => {
          surface.hidden = false;
          launch.setAttribute('aria-expanded', 'true');
          surface.querySelector('[tabindex]')?.focus();
        };
      </script>`, async (page, url) => {
        await page.goto(url);
        await page.locator('#launch').press('Enter');
        await page.locator('#surface').waitFor();
        const outside = page.locator('#outside');
        await outside.click();
        assert.ok(await outside.evaluate(node => node === document.activeElement));
        assert.ok(await page.locator('#surface').isVisible(), 'background remains usable with the popup open');
      });
    assert.deepEqual(dialogPairs(result), []);
    assert.ok(opening.every(row => row.dialog === null && row.dialogObservations === undefined));
    assert.deepEqual(result.axe.map(row => row.state), ['initial']);
  });
}

test('a full-screen menu-only click catcher with keyboard-usable background is not a modal', async () => {
  const { opening, result } = await run('menu-click-catcher', `
    <button id="launch" onclick="document.querySelector('#surface').hidden = false">View choices</button>
    <div id="surface" hidden style="position:fixed;inset:0"><div style="position:absolute;top:7rem;left:1rem">${menu}<button tabindex="-1" onclick="document.querySelector('#surface').hidden = true">Dismiss</button></div></div>
    <button id="outside">Save preferences</button>`, async (page, url) => {
    await page.goto(url);
    await page.locator('#launch').press('Enter');
    await page.locator('#surface').waitFor();
    const outside = page.locator('#outside');
    assert.ok(await outside.evaluate(node => {
      const {x,y,width,height} = node.getBoundingClientRect();
      return document.elementFromPoint(x + width/2, y + height/2) === document.querySelector('#surface');
    }), 'the wrapper intercepts pointer input over the background control');
    await page.keyboard.press('Tab');
    assert.ok(await outside.evaluate(node => node === document.activeElement), 'Tab still reaches the background control');
    assert.ok(await page.locator('#surface').isVisible());
  });
  assert.deepEqual(dialogPairs(result), []);
  assert.ok(opening.every(row => row.dialog === null && row.dialogObservations === undefined));
  assert.deepEqual(result.axe.map(row => row.state), ['initial']);
});

for (const [key, attrs, style] of [
  ['roleless-overlay', '', 'position:fixed;inset:2rem;background:white'],
  ['explicit-modal', 'role="dialog" aria-modal="true"', 'position:absolute;top:7rem;left:1rem'],
]) {
  test(`${key} retains name, focus entry and trap findings with a nested menu and menu opener hint`, async () => {
    const { opening, result } = await run(key, `
      <button id="launch" aria-haspopup="menu" onclick="document.querySelector('#surface').hidden = false">Configure workspace</button>
      <div id="surface" ${attrs} style="${style}" hidden><h2>Workspace arrangement</h2>${menu}<button id="inside">Keep layout</button></div>
      <button id="outside">Save preferences</button>`);
    assert.deepEqual(dialogPairs(result), [['dialog-entry','#surface'],['dialog-name','#surface'],['dialog-trap','#surface']]);
    assert.ok(opening.every(row => row.dialog?.target === '#surface'));
    assert.ok(opening.some(row => row.dialogObservations.some(step => step.focused === '#outside' && !step.inside)));
  });
}

test('an explicit modal containing only a menu still receives dialog name and entry audits', async () => {
  const { opening, result } = await run('explicit-modal-only-menu', `
    <button id="launch" onclick="document.querySelector('#surface').hidden = false">View choices</button>
    <div id="surface" role="dialog" aria-modal="true" hidden style="position:fixed;inset:0">${menu}</div>
    <button id="outside">Save preferences</button>`);
  assert.deepEqual(dialogPairs(result), [['dialog-entry','#surface'],['dialog-name','#surface']]);
  assert.ok(opening.every(row => row.dialog?.target === '#surface'));
});

for (const [key, content] of [
  ['compact-inert', '<button id="inside">Keep layout</button>'],
  ['compact-inert-menu', menu],
]) {
  test(`${key} with newly inert background retains modal name and entry audits`, async () => {
    const { opening, result } = await run(key, `
      <div id="background"><button id="launch">Configure workspace</button><button id="outside">Save preferences</button></div>
      <div id="surface" hidden style="position:absolute;top:7rem;left:1rem">${content}</div>
      <script>document.querySelector('#launch').onclick = () => {
        document.querySelector('#surface').hidden = false;
        document.querySelector('#background').inert = true;
      };</script>`);
    assert.deepEqual(dialogPairs(result), [['dialog-entry','#surface'],['dialog-name','#surface']]);
    assert.ok(opening.every(row => row.dialog?.target === '#surface'));
  });
}

test('a native nonmodal dialog keeps its name audit and axe snapshot, but not a modal focus probe', async () => {
  const { opening, result } = await run('native-nonmodal', `
    <button id="launch" onclick="document.querySelector('#surface').show()">Configure workspace</button>
    <dialog id="surface"><button id="inside">Keep layout</button></dialog>
    <button id="outside">Save preferences</button>`);
  assert.deepEqual(dialogPairs(result), [['dialog-name','#surface']]);
  assert.ok(opening.every(row => row.dialog === null && row.dialogObservations === undefined));
  assert.deepEqual(result.axe.map(row => row.state), ['initial','dialog-open','dialog-open']);
});
