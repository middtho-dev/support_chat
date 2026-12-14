'use strict';
// Run from repository root with PLAYWRIGHT_MODULE and optional AUDIT_CHROMIUM_PATH.
// Synthetic DOM and in-memory API only. No external requests or service credentials.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.AUDIT_CHROMIUM_PATH||undefined,args:process.getuid?.()===0?['--no-sandbox']:[]});
 try{
 const page=await browser.newPage({viewport:{width:360,height:800}});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setContent('<section id="talk"></section><section id="kv9"></section>');
 await page.evaluate(()=>{
  window.S={view:'talk',token:'test'};window.calls=[];window.revision=1;window.state={config:{maxVoice:6,maxRooms:12},accounts:[{id:'one',name:'Алиса',device:'device-a'},{id:'two',name:'Кира',device:'device-b'}],rooms:[{id:'room1',name:'Test'}],online:[],releases:[],audit:[]};
  window.adminMaintenanceApi=async(url,args)=>{if(args)calls.push([url,args]);return url.includes('kv9')?{policy:{enabled:false,domains:['abc.test'],revision,history:[]},notifications:[]}:structuredClone(state)};
  window.crypto.randomUUID ||=()=>String(Math.random());
  const timer=window.setTimeout;window.setTimeout=(f,t,...args)=>t===15000?(window.tick=f,0):timer(f,t,...args);
 });
 for(const key of ['talk','kv9'])await page.addScriptTag({path:'public/js/admin-'+key+'.js'});
 await page.addStyleTag({path:'public/css/client-panels.css'});
 await page.evaluate(()=>TalkPanel.open());await page.fill('#talk-max-voice','7');await page.fill('#talk-accounts','Кира');assert.equal(await page.locator('.talk-user:visible').count(),2);
 await page.evaluate(async()=>{state.online=[{voice:true}];await tick()});assert.equal(await page.inputValue('#talk-max-voice'),'7');assert.equal(await page.evaluate(()=>document.activeElement.id),'talk-accounts');
 await page.evaluate(async()=>{TalkPanel.pause();await TalkPanel.open()});assert.equal(await page.inputValue('#talk-max-voice'),'7');
 await page.click('[data-delete-room]');await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>calls.length),0);
 await page.evaluate(async()=>{TalkPanel.pause();S.view='kv9';await Kv9Panel.open()});await page.fill('#kv9-notification-title','title');await page.fill('#kv9-notification-body','<b>body</b>');await page.fill('#kv9-domains','example.org');
 await page.evaluate(async()=>{Kv9Panel.pause();revision++;await Kv9Panel.open()});assert.equal(await page.inputValue('#kv9-notification-title'),'title');assert.equal(await page.inputValue('#kv9-domains'),'example.org');assert.equal(await page.isDisabled('#kv9-save'),true);
 await page.click('#kv9-notification-send');assert.equal(await page.textContent('#kv9-preview-body'),'<b>body</b>');assert.equal(await page.evaluate(()=>calls.length),0);await page.keyboard.press('Escape');
 await page.evaluate(async()=>{Kv9Panel.reset();S.token='other';await Kv9Panel.open()});assert.equal(await page.inputValue('#kv9-notification-title'),'');assert.deepEqual(errors,[]);console.log('Talk and KV9_ draft, refresh, search, preview and operator isolation checks passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
