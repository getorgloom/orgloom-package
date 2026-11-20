'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),output=path.join(root,'test-results/security');
const marker='OL_SECURITY_EXECUTED';
const payloads=[
  `console.log('${marker}')`,
  `<img src=x onerror="console.log('${marker}');window.__dataExecuted=true">`,
  `<svg onload="console.log('${marker}');window.__dataExecuted=true"></svg>`,
  `</textarea><img src=x onerror="console.log('${marker}')">`,
  `</script><script>console.log('${marker}');window.__dataExecuted=true</script>`,
  `" autofocus onfocus="console.log('${marker}')" data-attack="`,
  `javascript:console.log('${marker}')`,
  `&#60;img src=x onerror=console.log('${marker}')&#62;`,
  `${'${'}console.log('${marker}')}`,
];

test('packaged canvas treats hostile JSON, CSV, editor and migration values as data',async()=>{
  const logs=[],errors=[],network=[],calls=[];
  const identity={orgId:'00D000000000001AAA',userId:'005000000000001AAA',displayName:'Security fixture',timeZone:'UTC',instanceUrl:'https://fixture.my.salesforce.com',lightningOrigin:'https://fixture.lightning.force.com'};
  const fields=[{name:'Id',type:'id'},{name:'Name',type:'string',nameField:true,createable:true,updateable:true},{name:'Description',type:'textarea',length:'10" data-injected-length="yes',createable:true,updateable:true},{name:'Website',type:'url',createable:true,updateable:true}].map(f=>({label:f.name,nillable:f.name!=='Name',length:32000,...f}));
  fields.push({name:'ParentId',label:'Parent Account',type:'reference',referenceTo:['Account'],nillable:true,createable:true,updateable:true});
  fields.push({name:'Fixture__c',label:payloads[5],type:'string',nillable:true,createable:true,updateable:true});
  const describe={name:'Account',label:'Account',labelPlural:'Accounts',keyPrefix:'001',createable:true,updateable:true,deletable:true,fields,recordTypes:[],childRelationships:[]};
  const caps=Object.fromEntries(['browse-records','soql-import','upload-records','bulk-edit-records','save-canvas','open-saved-canvas','share-canvas','run-script','auto-fill-records','recall-upload','export-canvas','export-records'].map(k=>[k,true]));
  const hostileTitle = 'Q4 "><img src=x onerror="window.__dataExecuted=true"> &amp; forecast';
  const recipient = {...identity,userId:'005000000000002AAA',displayName:payloads[5]};
  caps['create-slot-canvas']=true;
  const canvasId = 'a00000000000001AAA';
  let savedCanvas, grantedRole;
  function remote(op,body,user = identity){
    calls.push({op,body});let data;
    if(op==='capabilities')data={capabilities:caps,edition:'team'};
    else if(op==='objects')data=[describe];
    else if(op==='describe')data=describe;
    else if(op==='capabilityCheck')data={ok:true};
    else if(op==='layout')data={available:false,fields,sections:[],fieldPerms:Object.fromEntries(fields.map(f=>[f.name,{createable:f.createable,updateable:f.updateable}]))};
    else if(op==='history:list')data=[];
    else if(op==='canvas:create' && user===identity){
      savedCanvas={id:canvasId,title:body.name,payload:body.payload,versionId:'v1'};
      data={...savedCanvas,ownedByMe:true};
    }
    else if(op==='shareUsers')data={users:[
      {id:'005000000000003AAA',name:'Other teammate',email:'qa2@example.invalid',username:'qa2'},
      {id:recipient.userId,name:recipient.displayName,email:'qa@example.invalid',username:'qa'},
    ]};
    else if(op==='canvas:grant' && user===identity && body.id===canvasId && body.recipientSfUserId===recipient.userId){
      grantedRole=body.role;
      data={notificationMode:'saved-canvases'};
    }
    else if(op==='canvas:shares' && body.id===canvasId)data={directShares:grantedRole?[{sfUserId:recipient.userId,name:recipient.displayName,role:grantedRole}]:[]};
    else if(op==='canvas:list')data={items:savedCanvas && (user===identity || grantedRole)
      ? [{id:canvasId,title:savedCanvas.title,ownedByMe:user===identity,role:user===identity?'owner':grantedRole}] : []};
    else if(op==='canvas:open' && body.id===canvasId && (user===identity || grantedRole))data={...savedCanvas,ownedByMe:user===identity,recipientRole:user===identity?null:grantedRole};
    else if(op==='migrationMatch')data={matches:[],records:[]};
    else if(op==='recovery:write')data={savedAt:new Date().toISOString()};
    else if(op==='recovery:discard')data={ok:true};
    else if(op==='reads:graph')data={nodes:[],edges:[]};
    else if(op==='reads:counts')data={counts:[]};
    else if(op==='reads:lookup')data={records:[{id:'001000000000001AAA',title:payloads[1],subtitle:payloads[5],apiName:'Account'}]};
    else return {status:400,data:{message:'Fixture does not implement '+op}};
    return {status:200,data};
  }
  let origin;
  const server=http.createServer((req,res)=>{
    if(req.url==='/' || req.url==='/recipient'){
      // Use the generated Visualforce page and its exact script order. Replace
      // only server template expressions and the platform remoting boundary.
      // Deliberately add NO CSP: escaping must stand on its own, without a
      // synthetic policy hiding an injection that Salesforce might allow.
      const source=fs.readFileSync(path.join(root,'force-app/main/default/pages/OrgLoomNative.page'),'utf8');
      const html=source.replace(/<\/?apex:page[^>]*>/g,'').replace(/\{!URLFOR\(\$Resource.OrgLoomNativeAssets, '([^']+)'\)\}/g,'/$1')
        .replace(/<script>window\.__ORGLOOM_NATIVE_IDENTITY__[\s\S]*?<\/script>/,'<script>window.__ORGLOOM_NATIVE_IDENTITY__='+JSON.stringify(req.url==='/recipient'?recipient:identity)+';window.__ORGLOOM_NATIVE_REMOTE__="fixture.invoke";</script>');
      res.setHeader('Content-Type','text/html');res.end(html);return;
    }
    const url=new URL(req.url,origin).pathname;
    const base=url.startsWith('/native/')?path.join(root,'web'):url.startsWith('/vendor/')?path.join(root,'vendor/libraries'):path.join(root,'vendor/upstream/packages/canvas/src/public');
    const relative=url.replace(/^\/(native|vendor)\//,'/');
    const file=path.resolve(base,'.'+relative);
    if(!file.startsWith(base+path.sep)||!fs.existsSync(file)){res.statusCode=404;res.end();return;}
    res.setHeader('Content-Type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'application/octet-stream');res.end(fs.readFileSync(file));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+server.address().port;
  let browser,page;
  fs.mkdirSync(output,{recursive:true});
  try{
    browser=await chromium.launch({headless:true,...(process.env.SECURITY_BROWSER_EXECUTABLE?{executablePath:process.env.SECURITY_BROWSER_EXECUTABLE}:{})});
    async function openPage(user, route) {
      const client=await browser.newPage({viewport:{width:1500,height:1000}});
      client.on('console',m=>logs.push(m.text()));
      client.on('pageerror',e=>errors.push(e.message));
      await client.route('**/*',request=>{
        if(request.request().url().startsWith(origin+'/'))return request.continue();
        network.push(request.request().url());
        return request.abort();
      });
      await client.exposeFunction('securityNativeRemote',(op,body)=>remote(op,body,user));
      await client.addInitScript(identity=>{
        for(const name of ['dismissed','completed'])localStorage.setItem('orgloom:native:guide:'+identity.orgId+':'+identity.userId+':'+name,'1');
        window.Visualforce={remoting:{Manager:{invokeAction:(_remote,op,raw,callback)=>window.securityNativeRemote(op,JSON.parse(raw)).then(reply=>callback(JSON.stringify(reply),{status:true}))}}};
      },user);
      await client.goto(origin+route);
      await client.getByRole('button',{name:'+ Add records',exact:true}).waitFor();
      return client;
    }
    page=await openPage(identity,'/');
    const filePayload={_meta:{app:'Org Loom',version:1,exportedFrom:identity.orgId},schema:{objects:[]},records:payloads.map((value,i)=>({id:i+1,objectName:'Account',label:payloads[1],values:{Name:value,Description:value,Website:value},x:(i%3)*350,y:Math.floor(i/3)*240})),associations:[]};
    await page.getByRole('button',{name:'+ Add records',exact:true}).click();
    await page.locator('[data-add-menu="fixture"]').click();
    await page.locator('.import-canvas-modal input[type=file]').setInputFiles({name:'hostile.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(filePayload))});
    await page.waitForFunction(()=>document.querySelectorAll('.record-card').length===9);
    await page.getByRole('button',{name:'Fit canvas',exact:true}).click();
    await page.screenshot({path:path.join(output,'before-editors.png')});
    for(let i=0;i<payloads.length;i++){
      // Cytoscape's overlay receives the pointer; the HTML label is visual only.
      const card=page.locator(`.record-card[data-rec-id="${i+1}"]`);
      if(i===1){
        await card.dispatchEvent('contextmenu', {button:2});
        await page.locator('.card-more-popup [data-card-action="edit"]').click();
      }else{
        await card.locator('.record-title').dblclick({force:true,timeout:5000});
      }
      const editor=page.locator('.modal.is-inline').last();
      await editor.locator('.field[data-field="Name"] input').waitFor();
      assert.equal(await editor.locator('.field[data-field="Name"] input').inputValue(),payloads[i]);
      assert.equal(await editor.locator('.field[data-field="Description"] textarea').inputValue(),payloads[i]);
      assert.equal(await editor.locator('.field[data-field="Name"] input').getAttribute('maxlength'), '32000');
      assert.equal(await editor.locator('.field[data-field="Description"] textarea').getAttribute('maxlength'), null);
      assert.equal(await editor.locator('[data-injected-length]').count(), 0);
      if (i === 0) {
        const picker = editor.locator('.field[data-field="ParentId"] .lookup-picker');
        await picker.locator('.lookup-search').fill('parent');
        const match = picker.locator('.lookup-result[data-pick-id]');
        assert.equal(await match.locator('.lookup-result-title').textContent(), payloads[1]);
        assert.ok((await match.locator('.lookup-result-sub').textContent()).includes(payloads[5]));
        await match.click();
        assert.equal(await picker.locator('input[type="hidden"]').inputValue(), '001000000000001AAA');
        assert.equal(await picker.locator('.lookup-selected-label').textContent(), 'Account · ' + payloads[1]);
      }
      assert.equal(await page.locator('img[onerror],svg[onload],[data-attack]').count(),0);
      await editor.locator('.modal-close[data-close]').click();
    }
    await page.locator('.record-card[data-rec-id="2"]').dispatchEvent('contextmenu',{button:2});
    await page.locator('[data-card-action="to-field-slot"]').click();
    const config=page.locator('.slot-config-modal');
    assert.ok((await config.locator('h3').textContent()).includes(payloads[1]));
    const fieldRow=config.locator('[data-slot-field-row]').filter({has:page.locator('[data-fname="Fixture__c"]')});
    assert.equal(await fieldRow.locator('.field-slot-pick-label').textContent(),payloads[5]);
    assert.equal(await fieldRow.getAttribute('data-search'),payloads[5]+' Fixture__c');
    await fieldRow.locator('input').check();
    assert.equal(await config.locator('input[data-fname]:checked').getAttribute('data-fname'),'Fixture__c');
    assert.equal(await config.locator('[data-attack],img[onerror]').count(),0);
    await config.getByRole('button',{name:'Cancel'}).click();
    await page.screenshot({path:path.join(output,'hostile-records.png')});
    await page.evaluate(payload=>{
      for(const record of payload.records)record.values.Missing__c=record.values.Description;
      window.__migrationReview=window.OrgLoomNativeMigration.start(payload,{},async()=>{});
    },filePayload);
    await page.waitForSelector('.mm-decision-card');await page.locator('[data-mm-primary]').click();
    assert.ok((await page.locator('.mm-differences').innerText()).includes(marker));
    assert.equal(await page.locator('img[onerror],svg[onload],[data-attack]').count(),0);
    await page.locator('[data-mm-close]').click();
    await page.getByRole('button',{name:'+ Add records',exact:true}).click();await page.locator('[data-add-menu="fixture"]').click();
    await page.locator('.import-canvas-modal input[type=file]').setInputFiles({name:'malformed.json',mimeType:'application/json',buffer:Buffer.from('{"Name":'+payloads[1])});
    await page.getByText(/Could not load file:/).waitFor();
    await page.locator('.import-canvas-modal .modal-close').click();
    const cell=value=>'"'+value.replaceAll('"','""')+'"';
    await page.getByRole('button',{name:'+ Add records',exact:true}).click();await page.locator('[data-add-menu="csv"]').click();
    await page.locator('#lcsv-file-input').setInputFiles({name:'Account.csv',mimeType:'text/csv',buffer:Buffer.from('Name,Description\r\n'+payloads.map(value=>cell(value)+','+cell(value)).join('\r\n'))});
    await page.locator('#linked-csv-confirm').click();
    await page.waitForFunction(()=>document.querySelectorAll('.record-card').length===18);
    await page.locator('[data-bulk-share]').click();
    await page.locator('#prompt-modal-input').fill(hostileTitle);
    await page.locator('#prompt-modal-submit').click();
    const share=page.locator('.canvas-share-modal');
    assert.equal(await share.locator('h3').textContent(), 'Share canvas - '+hostileTitle);
    assert.equal(savedCanvas.title,hostileTitle);
    await share.locator('input[type=search]').fill('qa');
    const match=share.locator('.sf-user-picker-row').filter({hasText:recipient.displayName});
    assert.equal(await match.locator('.sf-user-picker-name').textContent(),recipient.displayName);
    await match.click();
    assert.equal(await share.locator('.sf-user-picker-selected-name').textContent(),recipient.displayName);
    await share.locator('#cs-role').selectOption('viewer');
    await share.locator('#cs-link-send').click();
    assert.ok((await page.locator('.app-confirm-modal p').textContent()).includes(recipient.displayName));
    await page.locator('[data-cf-confirm]').click();
    assert.equal(await share.locator('.cs-link-person-name').textContent(),recipient.displayName);
    assert.equal(grantedRole,'viewer');
    const viewer=await openPage(recipient,'/recipient');
    await viewer.locator('[data-app-canvases]').click();
    const row=viewer.locator('.tpl-item');
    assert.equal(await row.locator('.tpl-name').evaluate(el=>el.firstChild.textContent.trim()),hostileTitle);
    assert.equal(await row.locator('[data-tpl-load]').getAttribute('data-tpl-load'),canvasId);
    assert.equal(await row.locator('[data-tpl-load]').getAttribute('data-tpl-title'),hostileTitle);
    assert.equal(await row.locator('.tpl-share,.tpl-del').count(),0);
    assert.equal(await viewer.locator('img[onerror],svg[onload],[data-attack]').count(),0);
    await row.locator('[data-tpl-load]').click();
    await viewer.locator('#share-recipient-banner.share-recipient-banner--viewer').waitFor();
    assert.equal(await viewer.locator('#canvas-name-text').textContent(),hostileTitle);
    assert.equal(await viewer.locator('img[onerror],svg[onload],[data-attack]').count(),0);
    assert.equal(await viewer.evaluate(()=>window.__dataExecuted),undefined);
    assert.equal(await page.locator('img[onerror],svg[onload],[data-attack]').count(),0);
    assert.equal(await page.evaluate(()=>window.__dataExecuted),undefined);
    assert.ok(!logs.includes(marker));assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
    assert.ok(!calls.some(c=>/^upload/.test(c.op)),'Rendering cannot trigger a Salesforce upload');
    // Positive control: this harness has no CSP, so the console monitor really
    // detects an executable inline script if one ever slips into rendered data.
    await page.evaluate(()=>{const s=document.createElement('script');s.textContent='console.log("OL_SECURITY_MONITOR_CONTROL")';document.body.append(s);});
    assert.ok(logs.includes('OL_SECURITY_MONITOR_CONTROL'));
    fs.writeFileSync(path.join(output,'browser.json'),JSON.stringify({payloads:payloads.length,surfaces:['JSON imports','record cards','record editors','migration decisions','migration field differences','malformed JSON errors','CSV imports','record-card actions','request field labels','owner save and grant','recipient list and load'],executedPayloads:0,unexpectedNetwork:network,unhandledErrors:errors,csp:'None added; escaping tested independently of Salesforce CSP',remote:'Mocked Visualforce boundary; production native adapter and generated page script order'},null,2));
  }catch(error){
    fs.writeFileSync(path.join(output,'browser-failure.json'),JSON.stringify({error:error.stack,errors,logs,network,calls,text:page?await page.locator('body').innerText():''},null,2));throw error;
  }finally{await browser?.close();await new Promise(r=>server.close(r));}
});
