import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {serve} from '../scripts/local.mjs';
import {runFixture} from '../scripts/scenarios.mjs';

test('external forms exercise blank, DOM-invalid, and DOM-valid input without submission traffic', {timeout:60000}, async () => {
  const scratchRoot=process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA,'hermes','cache','scratch') : process.env.TMPDIR || tmpdir();
  await mkdir(scratchRoot,{recursive:true});
  const fixtures=await mkdtemp(join(scratchRoot,'fixproof-m15-forms-'));
  const requests=[];
  const sink=createServer((req,res)=>{requests.push([req.method,req.url]);res.writeHead(204).end();});
  await new Promise(resolve=>sink.listen(0,'127.0.0.1',resolve));
  const address=`http://127.0.0.1:${sink.address().port}/receive`;
  const fixture='dispatch.html';
  try {
    await writeFile(join(fixtures,fixture),`<!doctype html><html lang="en"><meta charset="utf-8"><title>Dispatch</title><style>
      #notice.reject { color: #a00018; background-color: #fff0f0; border: 2px solid #a00018; }
      #notice.accept { color: #005420; background-color: #ecffec; }
      </style><main><h1>Dispatch</h1>
      <form id="dispatch" action="${address}" method="post" novalidate>
        <label>Operator <input id="operator" name="operator" required></label>
        <label>Routing mark <input id="mark" name="mark" pattern="[A-Z]{3}-[0-9]{2}" required></label>
        <label>Reply address <input id="reply" name="reply" type="email" required></label>
        <p id="notice" hidden></p><button id="send">Queue dispatch</button>
      </form>
      <form action="${address}"><label>Reference link <input id="reference" name="reference" type="url" required></label><button id="native">Send reference</button></form>
      <form action="${address}"><label>Seal <input name="seal" required pattern="(?=DELTA)[A-Z]{5}"></label><button id="unsupported">Send seal</button></form>
      <form action="${address}" novalidate><label>Secret <input name="secret" required type="password" value="dummy-not-a-secret"></label><button id="restricted">Send secret</button></form>
      </main><script>
      const form=document.querySelector('#dispatch'), notice=document.querySelector('#notice');
      form.addEventListener('submit',event=>{
        event.preventDefault();
        const field=id=>document.querySelector(id).validity;
        const accepted=[...form.elements].every(node=>node.validity.valid);
        notice.className=accepted?'accept':'reject';
        notice.textContent=accepted ? 'Dispatch queued' : [field('#operator').valueMissing?'operator missing':'operator present',
          field('#mark').patternMismatch?'routing mismatch':'no routing mismatch',
          field('#reply').typeMismatch?'address mismatch':'no address mismatch'].join('; ');
        notice.hidden=false;
      });</script></html>`);
    const server=await serve({fixtures,documents:[fixture]});
    try {
      const browser=await chromium.launch();
      try {
        const result=await runFixture(await browser.newPage(),server.url,'synthetic-dispatch',{fixture});
        const pointer=(target,formMode)=>result.observations.find(row=>row.target===target && row.action==='pointer' && row.formMode===formMode);
        const textChange=(row,text)=>['text','visible'].every(property=>row?.evidence.changes.some(change=>
          change.target==='#notice' && change.property===property && change.after===(property==='text'?text:true)));
        const blank=pointer('#send','blank');
        assert.ok(textChange(blank,'operator missing; no routing mismatch; no address mismatch'),
          `initial blank values reach custom submit: ${JSON.stringify({form:blank?.evidence.form,changes:blank?.evidence.changes})}`);
        const invalid=pointer('#send','invalid');
        assert.ok(textChange(invalid,'operator missing; routing mismatch; address mismatch'),'nonempty wrong pattern/type values reach custom submit');
        assert.deepEqual(invalid.formInputs.map(row=>row.violations),[['valueMissing'],['patternMismatch'],['typeMismatch']]);
        assert.equal(invalid.formSubmission,'synthetic-submit');
        assert.deepEqual(invalid.evidence.form.invalidEvents,[]);
        assert.deepEqual(invalid.evidence.form.submitEvents,[{submitter:'#send',prevented:true}]);
        assert.equal(invalid.evidence.form.fields.every(row=>row.before.nativeValid===false),true);
        const valid=pointer('#send','valid');
        assert.ok(textChange(valid,'Dispatch queued'),'DOM-valid values reach the success path');
        assert.equal(valid.evidence.form.fields.every(row=>row.before.nativeValid===true),true);
        const nativeInvalid=pointer('#native','invalid');
        assert.deepEqual(nativeInvalid.formInputs[0].violations,['typeMismatch']);
        assert.equal(nativeInvalid.formSubmission,'native-validation-unobserved');
        assert.deepEqual(nativeInvalid.evidence.form.invalidEvents,[]);
        assert.deepEqual(nativeInvalid.evidence.form.submitEvents,[]);
        assert.deepEqual(pointer('#native','valid').evidence.form.submitEvents,[{submitter:'#native',prevented:false}]);
        assert.ok(!result.findings.some(row=>row.target==='#reference' && /^(?:error-|invalid-state)/.test(row.check)));
        const unsupported=result.coverage.forms.find(row=>row.target==='#unsupported' && row.mode==='valid');
        assert.equal(unsupported?.status,'skipped');
        assert.ok(unsupported.fields.some(row=>row.reason==='no-valid-sample'));
        assert.equal(pointer('#unsupported','valid'),undefined);
        assert.deepEqual(result.coverage.forms.filter(row=>row.target==='#restricted' && row.status==='skipped').map(row=>row.reason),
          ['sensitive-or-file-control','sensitive-or-file-control']);
        assert.deepEqual(pointer('#restricted','initial').evidence.form.submitEvents,[]);
        assert.ok(!JSON.stringify(result).includes('dummy-not-a-secret'));
        assert.deepEqual([...server.externalSha256.keys()],[fixture]);
        assert.deepEqual(requests,[]);
      } finally {await browser.close();}
    } finally {await server.close();}
  } finally {
    await new Promise(resolve=>sink.close(resolve));
    await rm(fixtures,{recursive:true,force:true});
  }
});