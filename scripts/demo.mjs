import { writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { serve } from './local.mjs';

const server=await serve();
try {
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage();
    const external=[];
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===new URL(server.url).origin) return route.continue();
      external.push(url.origin); return route.abort();
    });
    await page.goto(server.url);
    const self=await page.evaluate(async()=>{
      const {snapshotFixture}=await import('/collector.js');
      const raw=await snapshotFixture(document);
      return {findings:raw.findings,axe:raw.axe.flatMap(rule=>rule.nodes.filter(n=>n.target.length===1).map(n=>({rule:rule.id,target:n.target})))};
    });
    const button=page.getByRole('button',{name:'Run mock repair',exact:true});
    await button.focus(); await page.keyboard.press('Enter');
    await page.getByRole('status').getByText('Mock repair complete.',{exact:true}).waitFor({timeout:8000});
    const output=JSON.parse(await page.locator('#results').textContent());
    if(output.mode!=='MOCK'||output.benchmarkEligible!==false||output.results.length!==1||output.results[0].status!=='verified'||external.length) throw new Error('MOCK_SMOKE_FAILED');
    const result={mode:output.mode,benchmarkEligible:output.benchmarkEligible,chromium:browser.version(),result:output.results[0],selfAudit:self,externalRequests:external};
    await mkdir('evidence',{recursive:true});
    const path=`evidence/demo-mock-${randomUUID()}.jsonl`;
    await writeFile(path,JSON.stringify(result)+'\n',{flag:'wx'});
    console.log(JSON.stringify(result)); console.log(`JSONL ${path}`);
    if(self.findings.length || self.axe.length) throw new Error('APP_SHELL_AUDIT_FAILED');
  } finally { await browser.close(); }
} finally { await server.close(); }
