import {test} from 'node:test';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import assert from 'node:assert/strict';
const exec=promisify(execFile);
test('synthetic form task proof refuses live without key and verifies mock via real keyboard',async()=>{
 const env={...process.env}; delete env.FIXPROOF_MODEL_API_KEY;
 await assert.rejects(exec(process.execPath,['scripts/task-proof.mjs','--live'],{env}),/MODEL_KEY_REQUIRED/);
 const {stdout}=await exec(process.execPath,['scripts/task-proof.mjs'],{env,timeout:65000});
 const row=stdout.split(/\r?\n/).find(line=>line.startsWith('{'));
 const result=JSON.parse(row);
 assert.equal(result.mode,'MOCK'); assert.equal(result.benchmarkEligible,false);
 assert.equal(result.verified,true); assert.equal(result.taskRecovered,true);
 assert.equal(result.keyboardBefore.passed,false); assert.equal(result.keyboardAfter.passed,true);
 assert.match(result.diff,/^--- a\/fixtures\/proof-form.html/m);
 assert.match(result.diff,/^\+<input[^>]+aria-label="Contact email"/m);
});
