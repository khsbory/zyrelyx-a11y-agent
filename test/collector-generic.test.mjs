import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
let browser, moduleSource, axeSource;
test.before(async () => {
  const bundle = await build({
    stdin: { contents: 'export * from "./site/collector.js"', resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
    bundle: true, write: false, format: 'esm',
    plugins: [{ name: 'dependency-alias', setup(builder) {
      builder.onResolve({ filter: /^\.\/dom-accessibility\.js$/ }, () => ({ path: require.resolve('dom-accessibility-api') }));
    } }],
  });
  moduleSource = bundle.outputFiles[0].text;
  axeSource = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
  browser = await chromium.launch();
});
test.after(async () => { await browser?.close(); });

async function withPage(markup, fn) {
  const page = await browser.newPage();
  try {
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url === 'https://synthetic.invalid/') return route.fulfill({
        contentType: 'text/html', body: `<!doctype html><html lang="en"><meta charset="utf-8"><title>Synthetic</title><main>${markup}</main><script type="module">import * as collector from '/collector.js'; window.collector = collector;</script></html>`,
      });
      if (url === 'https://synthetic.invalid/collector.js') return route.fulfill({ contentType: 'text/javascript', body: moduleSource });
      if (url === 'https://synthetic.invalid/axe.min.js') return route.fulfill({ contentType: 'text/javascript', body: axeSource });
      return route.abort();
    });
    await page.goto('https://synthetic.invalid/');
    await page.waitForFunction(() => Boolean(window.collector));
    await fn(page);
  } finally { await page.close(); }
}

test('static findings use real semantics and unique CSS selectors, including unnamed controls without ids', async () => {
  await withPage(`
    <input name="whatever"><label>Topic<select><option>One</option></select></label>
    <textarea id="q:x"></textarea><input id="repeated"><input id="repeated">
    <button id="plain">Button</button><button id="real">Archive item</button>
    <input type="hidden" name="token"><input hidden><input aria-hidden="true">
    <input type="submit" value="Save draft">
  `, async page => {
    const result = await page.evaluate(async () => {
      const snapshot = await collector.snapshotFixture(document);
      return { axe: snapshot.axe, findings: snapshot.findings.map(({ check, target }) => ({
        check, target, count: document.querySelectorAll(target).length,
        tag: document.querySelector(target)?.localName,
      })) };
    });
    const fields = result.findings.filter(row => row.check === 'field-name');
    assert.equal(fields.length, 4);
    assert.equal(new Set(fields.map(row => row.target)).size, 4);
    assert.ok(fields.every(row => row.count === 1));
    assert.equal(fields.find(row => row.tag === 'textarea').target, '#q\\:x');
    assert.deepEqual(result.findings.filter(row => row.check === 'meaningless-name').map(row => row.target), ['#plain']);
    assert.ok(result.axe.some(row => row.id === 'label'));
  });
});

async function probe(page, selector, activate = loc => loc.click()) {
  await page.evaluate(selector => {
    // Assert behavioral output below even on versions that did not yet export a probe.
    window.currentProbe = collector.beginProbe?.(document, selector);
  }, selector);
  await activate(page.locator(selector));
  return page.evaluate(() => window.currentProbe?.end() ?? { findings: [], evidence: { changed: false }, dialog: null });
}

const signs = result => result.findings.map(({ check, target }) => [check, target]);

test('a pointer-only custom button reveals a controlled section without updating its expanded state', async () => {
  await withPage(`
    <span id="mode" role="button" tabindex="0" aria-expanded="false" aria-controls="pane">Options</span>
    <div id="pane" hidden><a href="#">Choice</a></div>
    <button disabled>Unavailable</button><fieldset disabled><button>Unavailable</button></fieldset>
    <div inert><button>Unavailable</button></div><button style="visibility:hidden">Unavailable</button>
    <span role="button" aria-disabled="true">Unavailable</span><input type="submit" value="Continue">
    <script>document.getElementById('mode').onclick = () => document.getElementById('pane').hidden = false;</script>
  `, async page => {
    const pointer = await probe(page, '#mode');
    assert.ok(signs(pointer).some(([check,target]) => check === 'expanded-state' && target === '#mode'));
    assert.equal(pointer.evidence.changed, true);
    assert.ok(pointer.evidence.mutations.some(row => row.target === '#pane' && row.attribute === 'hidden'));
    await page.reload();
    await page.waitForFunction(() => Boolean(window.collector));
    const keyboard = await probe(page, '#mode', async loc => { await loc.focus(); await page.keyboard.press('Enter'); });
    const compared = await page.evaluate(({ pointer, keyboard }) => ({
      focus: collector.activeSelector(document), actions: collector.actionTargets(document),
      keyboard: collector.compareActivation(pointer, keyboard, '#mode'),
      equal: collector.compareActivation(pointer, pointer, '#mode'),
    }), { pointer, keyboard });
    assert.equal(keyboard.evidence.changed, false);
    assert.equal(compared.focus, '#mode');
    assert.equal(compared.actions.length, 2);
    assert.ok(compared.actions.includes('#mode'));
    assert.equal(compared.keyboard.check, 'keyboard-toggle');
    assert.equal(compared.keyboard.target, '#mode');
    assert.equal(compared.equal, null);
  });
});

test('a visual toggle change supplies independent evidence for a stale pressed state', async () => {
  await withPage(`
    <button id="switcher" aria-pressed="false" data-pressed="false">Underline</button>
    <script>document.getElementById('switcher').onclick = e => e.currentTarget.dataset.pressed = 'true';</script>
  `, async page => {
    const result = await probe(page, '#switcher');
    assert.deepEqual(signs(result), [['pressed-state', '#switcher']]);
    assert.equal(result.evidence.customButton, false);
  });
});

test('live heuristic distinguishes changes with no live semantics, hidden live output, and an effective ancestor', async () => {
  await withPage(`
    <button id="go">Process</button>
    <div id="task-feedback"></div><div id="quiet" role="status" aria-hidden="true"></div>
    <div aria-live="polite"><span id="nested-output" class="status"></span></div>
    <div id="idle" role="status" hidden>Unchanged</div>
    <script>document.getElementById('go').onclick = () => {
      document.getElementById('task-feedback').textContent = 'Done';
      document.getElementById('quiet').textContent = 'Processed';
      document.getElementById('nested-output').textContent = 'Ready';
    };</script>
  `, async page => {
    const result = await probe(page, '#go');
    assert.deepEqual(signs(result), [['status-live','#task-feedback'], ['status-hidden','#quiet']]);
  });
});

test('new modal evidence names the dialog and provides real tab and close targets to the driver', async () => {
  await withPage(`
    <button id="launch" aria-haspopup="dialog">Edit record</button>
    <div id="overlay" role="dialog" aria-modal="true" hidden>
      <p tabindex="-1">Prompt</p><button id="next">Next step</button>
      <button tabindex="2">Close panel</button><button disabled>Unavailable</button>
    </div>
    <script>document.getElementById('launch').onclick = () => document.getElementById('overlay').hidden = false;</script>
  `, async page => {
    const result = await probe(page, '#launch');
    assert.deepEqual(signs(result), [['dialog-name','#overlay'], ['dialog-entry','#overlay']]);
    assert.equal(result.dialog.target, '#overlay');
    assert.equal(result.dialog.tabStops.length, 2);
    assert.equal(result.dialog.tabStops[1], '#next');
    assert.deepEqual(result.dialog.closeControls, [result.dialog.tabStops[0]]);
    assert.deepEqual(await page.evaluate(() => collector.getDialogState(document, '#overlay')), result.dialog);
  });
});

test('custom validation findings keep the originating field and submitter and ignore native validation', async () => {
  await withPage(`
    <form novalidate><label for="code">Item code</label><input id="code" name="sku" required>
      <p class="input-error" hidden></p><button id="commit">Keep item</button></form>
    <form><label>Reference<input id="native" name="ref" required></label><button id="native-submit">Continue</button></form>
    <script>document.getElementById('commit').form.onsubmit = e => {
      e.preventDefault(); const msg = e.currentTarget.querySelector('p');
      msg.hidden = false; msg.textContent = 'An item code is required';
    };</script>
  `, async page => {
    const result = await probe(page, '#commit');
    assert.deepEqual(signs(result).sort(), [['error-description','#code'],['error-focus','#code'],['invalid-state','#code']]);
    assert.equal(result.evidence.form.fields[0].name, 'sku');
    assert.equal(result.evidence.form.fields[0].after.name, 'Item code');
    assert.ok(result.findings.every(row => row.observed.action === '#commit'));
    const native = await probe(page, '#native-submit');
    assert.deepEqual(native.findings, []);
    assert.equal(native.evidence.form.invalidEvents[0].target, '#native');
    assert.equal(native.evidence.focus.after, '#native');
  });
});

test('a live attribute installed with the update is not treated as a pre-existing live region', async () => {
  await withPage(`
    <button id="notify">Run task</button><div id="output-area"></div>
    <script>document.getElementById('notify').onclick = () => {
      const output = document.getElementById('output-area');
      output.setAttribute('aria-live', 'polite'); output.textContent = 'Finished';
    };</script>
  `, async page => {
    assert.deepEqual(signs(await probe(page, '#notify')), [['status-live','#output-area']]);
  });
});

test('CSS hover alone does not count as pointer activation', async () => {
  await withPage(`
    <style>#chip + span {visibility:hidden} #chip:hover + span {visibility:visible}</style>
    <span id="chip" tabindex="0" role="button">Preview</span><span>More information</span>
  `, async page => {
    const pointer = await probe(page, '#chip');
    assert.equal(pointer.evidence.changed, false);
  });
});

test('native dialog entry and validation with linked errors are clean', async () => {
  await withPage(`
    <button id="show">Compose note</button>
    <dialog id="compose" aria-label="Compose note"><form method="dialog"><button>Done</button></form></dialog>
    <form novalidate><label>Detail<input id="detail" name="d"></label><p id="detail-error" hidden></p><button id="apply">Apply</button></form>
    <script>
      document.getElementById('show').onclick = () => document.getElementById('compose').showModal();
      document.getElementById('apply').form.onsubmit = e => {
        e.preventDefault(); const field = document.getElementById('detail'); const error = document.getElementById('detail-error');
        error.hidden = false; error.textContent = 'Enter a detail';
        field.setAttribute('aria-invalid','true'); field.setAttribute('aria-describedby',error.id); field.focus();
      };
    </script>
  `, async page => {
    const modal = await probe(page, '#show');
    assert.deepEqual(signs(modal), []);
    assert.deepEqual(modal.dialog.closeControls, modal.dialog.tabStops);
    await page.locator(modal.dialog.closeControls[0]).click();
    const form = await probe(page, '#apply');
    assert.deepEqual(signs(form), []);
    assert.equal(form.evidence.focus.after, '#detail');
  });
});
