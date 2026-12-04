const fixtures = new Set(['form','modal','controls','alerts','control']);
export async function runFixture(page,base,key) {
  if (!fixtures.has(key)) throw new Error('UNKNOWN_FIXTURE');
  await page.goto(base);
  await page.locator('#fixture-picker').selectOption(key);
  await page.getByRole('button',{name:'Load fixture',exact:true}).click();
  await page.locator('#status').getByText('Fixture ready.',{exact:true}).waitFor();
  const frame=page.frameLocator('#fixture');
  await frame.getByRole('heading',{name:`FixProof ${key} fixture`,exact:true}).waitFor();
  const capture=async()=>page.evaluate(async()=>{
    const module=await import('/collector.js');
    return module.snapshotFixture(document.querySelector('#fixture').contentDocument);
  });
  const pre=await capture();
  const findings=[...pre.findings];
  const observations=[];
  const axe=[{state:'initial',violations:pre.axe}];
  const present=id=>Object.hasOwn(pre.elements,`#${id}`);
  const loc=id=>frame.locator(`#${id}`);
  const click=async id=>loc(id).click();
  const read=async(action,...ids)=>{
    const obs=await page.evaluate(async ids=>{
      const {semantic}=await import('/collector.js');
      const doc=document.querySelector('#fixture').contentDocument;
      return {focused:doc.activeElement?.id || null, targets:Object.fromEntries(ids.map(id=>[id,semantic(doc.getElementById(id))]))};
    },ids);
    observations.push({action,...obs});
    return obs;
  };
  const check=(ok,id,target,observed)=>{if(!ok)findings.push({check:id,target:`#${target}`,observed});};
  if(present('contact')){
    await click('send');
    const o=await read('submit empty form','email','email-error');
    check(o.targets['email-error'].visible && o.focused==='email','error-focus','email',o);
    check(o.targets['email-error'].visible && Boolean(o.targets['email-error'].text) && o.targets.email.description===o.targets['email-error'].text,'error-description','email',o);
    check(o.targets.email.invalid==='true','invalid-state','email',o);
  }
  if(present('preferences')){
    await click('open-dialog');
    const o=await read('open dialog','preferences');
    check(o.targets.preferences.visible && Boolean(o.targets.preferences.name),'dialog-name','preferences',o);
    check(o.focused==='first-dialog','dialog-entry','preferences',o);
    axe.push({state:'dialog-open',violations:(await capture()).axe});
    await loc('close-dialog').focus();
    await page.keyboard.press('Tab');
    const tab=await read('Tab from last control','preferences');
    check(tab.focused==='first-dialog','dialog-trap','preferences',tab);
    await click('close-dialog');
    const closed=await read('close dialog','preferences');
    check(!closed.targets.preferences.visible && closed.focused==='open-dialog','dialog-return','preferences',closed);
  }
  if(present('account-menu')){
    await click('account-menu');
    const expanded=await read('open account menu','account-menu','account-links');
    check(pre.elements['#account-menu'].expanded==='false' && expanded.targets['account-links'].visible && expanded.targets['account-menu'].expanded==='true','expanded-state','account-menu',expanded);
    await loc('filter').focus();
    await page.keyboard.press('Enter');
    const filtered=await read('Enter on filter','filter-result');
    check(filtered.targets['filter-result'].text==='Filtered items','keyboard-toggle','filter',filtered);
    await click('bold');
    const bold=await read('toggle bold','bold');
    check(pre.elements['#bold'].pressed==='false' && bold.targets.bold.pressed==='true','pressed-state','bold',bold);
  }
  if(present('save')){
    for (const [button,region,checkId,live,text] of [
      ['save','save-result','status-live','polite','Settings saved'],
      ['connect','connect-result','urgent-live','assertive','Could not connect'],
      ['upload','upload-result','status-update','polite','Upload complete'],
      ['cart','cart-result','status-hidden','polite','Item added'],
    ]) {
      await click(button);
      const o=await read(`activate ${button}`,region);
      const r=o.targets[region];
      check(pre.elements[`#${region}`].visible && pre.elements[`#${region}`].live===live && r.visible && r.live===live && r.text===text && r.text!==pre.elements[`#${region}`].text,checkId,region,o);
    }
  }
  return {key,findings,observations,axe,initial:pre.elements};
}
