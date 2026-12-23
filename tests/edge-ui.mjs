// Offline interaction test. The only bridge substitute exists in this test harness.
// It is injected into a fresh Edge context; no credentials, microphone or network.
import { chromium } from "playwright-core";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { readFile,mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
const root=fileURLToPath(new URL("../dist/",import.meta.url));
const artifacts=fileURLToPath(new URL("../.qa/frontend/",import.meta.url));
const artifactsEnabled=process.argv.includes("--screenshots");
if(artifactsEnabled)await mkdir(artifacts,{recursive:true});
const browser=await chromium.launch({channel:"msedge",headless:true,args:["--disable-background-networking","--no-first-run","--disable-sync"]});
let count=0;
try {
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:"zh-CN",offline:true,acceptDownloads:true});
 const page=await context.newPage();page.setDefaultTimeout(3600);
 const errors=[];page.on("pageerror",err=>{errors.push(err.message);console.log("UI ERROR",err.message);});
 const origin="https://tauri.localhost";
 await page.route("**/*",async r=>{
   const u=new URL(r.request().url());
   if(u.origin!==origin||!/^\/(?:assets\/[A-Za-z0-9._-]+\.(?:js|css)|index\.html|)$/.test(u.pathname)){await r.abort();return;}
   const p=u.pathname==="/"?"index.html":u.pathname.slice(1);
   await r.fulfill({body:await readFile(path.join(root,p)),contentType:p.endsWith(".css")?"text/css":p.endsWith(".js")?"text/javascript":"text/html;charset=utf-8"});
 });
 await page.addInitScript(()=>{
   window.isTauri=true;window.calls=[];
   window.fake={model:"",engine:"16k_zh",asr_mode:"realtime",voice_type:101001,proxy:"direct",sample_rate:16000};
   window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
   window.__TAURI_INTERNALS__={
     transformCallback(cb){window.emit=e=>cb({payload:e});return 1;},
     async invoke(name,args){
       if(name.startsWith("plugin:event|"))return 1;
       if(name!=="dispatch")throw Error("Unexpected command");
       const {action,payload:p}=args;
       window.calls.push(action);
       const emit=window.emit,id=p.roundId;
       const event=(type,extra={})=>emit({type,roundId:id,...extra});
       switch(action){
         case "settings_get":return window.fake;
         case "devices":return {inputs:[{id:"1",name:"虚构输入",isDefault:true,rate:48000,format:"f32",channels:1}],outputs:[]};
         case "settings_import_local":window.fake={...window.fake,has_secret_id:true,has_secret_key:true,has_base_url:true,has_api_key:true,model:"gateway-test"};return window.fake;
         case "settings_save":window.fake={...window.fake,...p};return window.fake;
         case "settings_clear":window.fake={};return {};
         case "app_id_lookup":return {app_id:"123456789"};
         case "model_list":return ["offline-test"];
         case "new_session":return {};
         case "turn_text":
           event("state",{channel:"turn",status:"working"});event("phase",{name:"submit",ms:0});
           event("phase",{name:"model_req",ms:30});
           event("phase",{name:"model_first",ms:280,streaming:true});event("model",{delta:"回"});event("model",{delta:"答"});
           event("phase",{name:"model_done",ms:300});
           event("model",{done:true,text:"回答"});
           event("round",{status:"success",metrics:{model_first:250,send_to_first:280},points:{submit:0,model_req:30,model_first:280,model_done:300}});
           event("state",{channel:"turn",status:"closed"});return {roundId:id};
         case "ptt_start":window.ptt=id;event("wave",{wave:[0,.2,.3,-.5,0],peak:.5,rms:.2,durationMs:400});return {roundId:id};
         case "ptt_cancel":case "ptt_finish":{
           const roundId=window.ptt;
           emit({type:"round",roundId,status:action==="ptt_cancel"?"cancelled":"success"});
           emit({type:"state",roundId,channel:"turn",status:"closed"});
           emit({type:"model",delta:"不应出现的迟到内容",roundId});return {stopping:true};
         }
         case "call_start":emit({type:"state",channel:"call",status:"listening",sessionId:"a"});return {roundId:id};
         case "call_mute":emit({type:"state",channel:"call",status:p.muted?"muted":"listening"});return {muted:p.muted};
         case "call_interrupt":emit({type:"state",channel:"call",status:"interrupting"});return {};
         case "call_stop":emit({type:"state",channel:"call",status:"closed"});return {stopping:true};
         case "local_start":case "local_record":
           emit({type:"test",id:"local",status:"running",detail:"开始自检"});
           emit({type:"wave",wave:[.3,-.3,.25,0],peak:.3,rms:.1,durationMs:3000});
           if(action==="local_record")emit({type:"state",channel:"sample",status:"ready",seconds:3});
           emit({type:"test",id:"local",status:"passed",detail:"仅在自动测试中生成",ms:3000});
           emit({type:"state",channel:"local",status:"closed"});return {};
         case "test_start":
           window.lastTest=p;
           for(const id of p.ids){
             emit({type:"test",id,status:"running",detail:"等待"});
             emit({type:"test_event",id,name:"tts.request",ms:5});
             emit({type:"test_event",id,name:"tts.first",ms:215});
             emit({type:"test",id,status:id==="async"?"partial":"passed",ms:220,detail:{text:"合成测试夹具",playable:id.startsWith("tts_")}});
           }
           emit({type:"state",channel:"tests",status:"tests_done"});return {};
         case "test_play":case "local_play":case "local_tone":emit({type:"state",channel:"player",status:"closed"});return {};
       }
       throw new Error("Unexpected offline operation: "+action);
     }
   };
 });
 const click=selector=>page.locator(selector).click();
 const shot=async name=>{if(artifactsEnabled)await page.screenshot({path:path.join(artifacts,name+".png")});};
 const check=async(name,fn)=>{await fn();assert.deepEqual(errors,[]);++count;console.log("PASS:",name);};
 const visible=async(selector)=>{await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const r=await page.locator(selector).boundingBox();const v=page.viewportSize();assert.ok(r&&r.y>=0&&r.y+r.height<=v.height+.1&&r.x>=0&&r.x+r.width<=v.width+.1,selector+" out of bounds "+JSON.stringify({r,v}));};
 const nav=name=>click('[data-nav="'+name+'"]');
 const calls=()=>page.evaluate(()=>window.calls);
 await page.goto(origin+"/");
 await check("启动只读设置，三入口，无自动云调用",async()=>{
   await page.waitForSelector("#hold");assert.deepEqual(await calls(),["settings_get"]);
   assert.equal(await page.locator("nav button").count(),3);
   assert.equal(await page.locator("#metrics .metric").count(),4);
   assert.equal(await page.locator("#metrics").textContent().then(t=>/\d/.test(t)),false);
   await shot("01-home");
 });
 await check("布局 1280/1024/800/640，拖动分隔条，主操作可见",async()=>{
   for(const [width,height] of [[1280,800],[1024,640],[800,550],[640,530]]){
     await page.setViewportSize({width,height});
     for(const selector of ["#hold","#send","#voice-call","#prompt","#new-session","#export"])await visible(selector);
   }
   await shot("02-narrow");
   await page.setViewportSize({width:1280,height:800});
   const a=await page.locator("#splitter").boundingBox();
   await page.mouse.move(a.x+4,200);await page.mouse.down();await page.mouse.move(a.x+90,200);await page.mouse.up();
   assert.ok(Number(await page.locator("#splitter").getAttribute("aria-valuenow"))>50);
   await page.locator("#splitter").dblclick();
 });
 await check("未配置不发模型请求；按需导入、遮罩与 CAM 查询后保存",async()=>{
   await page.fill("#prompt","测试");await click("#send");assert.equal((await calls()).includes("turn_text"),false);
   await click("#dismiss");await nav("settings");await shot("03-settings");
   await click("#import-settings");await click("#confirm-ok");await page.waitForFunction(()=>document.querySelector("#f-model").value==="gateway-test");
   assert.equal(await page.inputValue("#f-secret_key"),"");assert.match(await page.locator("#cloud-ready").innerText(),/AppID/);
   await click("#find-app");await click("#confirm-ok");await page.waitForFunction(()=>document.querySelector("#f-app_id").value==="123456789");
   await click("#save-settings");await page.waitForFunction(()=>document.querySelector("#saved-info").textContent!=="未保存");
   await nav("home");
 });
 await check("输入法确认不误发，Shift+Enter 换行，真实 UI 接收流和指标，迟到隔离",async()=>{
   await page.locator("#prompt").dispatchEvent("keydown",{key:"Enter",isComposing:true,bubbles:true});
   await page.locator("#prompt").press("Shift+Enter");assert.equal((await calls()).includes("turn_text"),false);
   await page.locator("#prompt").press("Enter");
   await page.waitForFunction(()=>document.querySelector("#metrics").textContent.includes("250"));
   assert.match(await page.locator("#messages").innerText(),/回答/);
   await shot("04-metrics");
   const rect=await page.locator("#hold").boundingBox();
   await page.mouse.move(rect.x+12,rect.y+8);await page.mouse.down();await page.mouse.move(rect.x+12,rect.y-88);await page.mouse.up();
   await page.waitForFunction(()=>window.calls.includes("ptt_cancel"));
   assert.doesNotMatch(await page.locator("#messages").innerText(),/迟到/);
   await page.locator(".turn").first().click();await page.waitForFunction(()=>document.querySelector("#metrics").textContent.includes("250"));
 });
 await check("模拟连续三轮、静音、打断、挂断，最小窗口始终可操作",async()=>{
   await page.setViewportSize({width:640,height:530});await click("#voice-call");await visible("#end-call");
   await page.evaluate(()=>{for(let i=0;i<3;i++){const roundId="c"+i;window.emit({type:"state",channel:"call",status:"speaking",roundId});window.emit({type:"transcript",text:"测试"+i,roundId});window.emit({type:"model",text:"确认"+i,roundId});window.emit({type:"round",status:"success",roundId});window.emit({type:"state",channel:"call",status:"listening"});}});
   assert.match(await page.locator("#captions").innerText(),/确认2/);
   await click("#mute-call");await page.waitForFunction(()=>document.querySelector("#call-state").textContent.includes("静音"));assert.match(await page.locator("#call-state").innerText(),/静音/);
   await click("#mute-call");await click("#interrupt-call");await shot("05-call");await click("#end-call");await visible("#hold");
   await page.setViewportSize({width:1280,height:800});
 });
 await check("默认不选额外计费项目；本机自检和录音不发云请求",async()=>{
   await nav("tests");await shot("06-tests");
   for(const id of ["translate","async","tts_large","tts_natural"])assert.equal(await page.locator('[data-id="'+id+'"]').isChecked(),false);
   await click("#only-local");await click("#record");assert.equal((await calls()).includes("test_start"),false);
   await page.waitForFunction(()=>document.querySelector("#sample").textContent.includes("3 秒"));
 });
 await check("一键测试可撤销，确认后本地先行，三档试听参数与首包",async()=>{
   await click("#run-tests");await click("#confirm-close");await page.waitForTimeout(90);assert.equal((await calls()).includes("test_start"),false);
   await page.locator('[data-id="tts_large"]').check();await page.locator('[data-id="tts_natural"]').check();
   await click("#run-tests");await click("#confirm-ok");
   await page.waitForFunction(()=>window.calls.includes("test_start"));
   const p=await page.evaluate(()=>window.lastTest);
   assert.equal(p.text,"你好，这是语音测试。");assert.equal(p.async_confirm,false);
   assert.equal(p.ids.length,8);assert.equal(p.voice_type,undefined);
   for(const tier of ["tts_basic","tts_large","tts_natural"]){
     assert.match(await page.locator("#hint-"+tier).innerText(),/210 ms/);
     assert.ok(await page.locator("#play-"+tier).isEnabled());
   }
   await click("#play-tts_basic");await click("#details-tts_basic");
   await shot("07-test-results");
 });
 console.log("Edge UI: "+count+" groups passed; test-only fixture IPC. No live service or hardware verification.");
}finally{await browser.close();}
