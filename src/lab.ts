import { $, $$, set, esc, visible, options, input, switcher, icon, task, button, ib, notify, confirmAction, paintWave, statusHtml } from "./ui.ts";
import { deviceOptions } from "./settings.ts";
import type { Devices } from "./settings.ts";
import { services, configured, estimate, isTts, defaultText, transports, show, safeError, normalizeStatus, isValue, voiceName, statusText, sampleServices } from "./domain.ts";
import type { Status, Dict, LabEvent } from "./domain.ts";
import { dispatch } from "./bridge.ts";
const serviceMap:Dict=Object.fromEntries(services.map(([id,name])=>[id,name]));
const voiceIds:Dict={tts_basic:101001,tts_large:501004,tts_natural:502001};
const onByDefault=["file","flash","realtime","sentence","tts_basic","model"];
const prompt="请只回复：语音测试成功。";
const rowParams=(id:string)=>{
  if(id==="async")return `<div class="spinner-panel">
    <label class="check-row"><input id="async-confirm" type="checkbox">启用直播流短测（最多 30 秒后尝试关闭，可能持续计费）</label>
    <p id="async-hint">未勾选时仅列任务，不能验证识别。请先在设置中填写直播流和公网回调。</p>
    <details class="more"><summary>${icon("right",14)}导入回调校验</summary>
    <div class="row gap8 wrap">
      <label>TaskId <input type="text" inputmode="numeric" id="callback-task" maxlength="20" autocomplete="off"></label>
      <label>CheckSum <input type="password" id="callback-sum" autocomplete="off"></label>
      <input id="callback-file" type="file" accept=".txt,.json" hidden>
      ${button("callback-import","选择原始正文并校验","file","small")}</div>
    <p id="callback-info" role="status">按原始字节校验，仅在本机处理，不会重新序列化。</p></details>
  </div>`;
  if(id==="file")return `<label class="field"><span>可选：公网可下载的录音 URL（填写后替代本地样本）</span><input type="password" id="file-url" placeholder="HTTPS 录音地址" autocomplete="off"></label>
    <p>停止只会终止本机轮询，不会取消腾讯云已创建的录音任务。</p>`;
  if(id==="model")return `<label class="field"><span>测试消息（最多 200 字）</span><input id="model-text" value="${esc(prompt)}" maxlength="200" autocomplete="off"></label>`;
  if(isTts(id))return `<p>同一段文字和接口用于横向对比，可在上方「合成参数」修改并重测。</p>${id==="tts_natural"?`<label class="field"><span>音色版本</span><select id="natural-voice"><option value="502001">超自然 · 智小柔 502001</option><option value="402000">超自然 2.0 · 云晓芙 402000（需确认资源包）</option></select></label>`:""}`;
  return `<p>${id==="translate"?"使用已保存的源语言、目标语言和翻译模型，不额外合成。":"使用已保存的通用识别引擎。"}更换本地样本后可单项重试。</p>`;
};
const cloudRow=([id,label,hint]:typeof services[number],idx:number)=>`
  <div class="test-row" id="test-${id}">
    <div class="test-overview">
      <label class="test-label"><input type="checkbox" class="choice" data-id="${id}" aria-label="勾选${label}" ${onByDefault.includes(id)?"checked":""}>
        <span><b>${label}</b><small id="hint-${id}">${hint}</small></span></label>
      <div id="status-${id}" class="result-badge">${statusHtml("unconfigured")}</div>
      <span id="time-${id}" class="time-cell">—</span>
      <div class="row test-actions">
        ${isTts(id)?button("play-"+id,"试听","play","small",'disabled'):""}
        ${button("run-"+id,"单测","","small",'aria-label="单测'+label+'"')}
        ${ib("details-"+id,"展开"+label+"详情","down")}
      </div>
    </div>
    <div id="extra-${id}" class="test-extra" hidden>
      <div class="checks" id="checks-${id}"></div>
      <div class="result-detail" id="detail-${id}">暂无实测记录。</div>
      ${rowParams(id)}
      <div class="row gap8 wrap">
        ${button("retry-"+id,"重新测试","reset","small")}
        ${sampleServices.includes(id)?button("change-"+id,"更换样本","upload","small"):""}
        ${button("configure-"+id,"修改设置","settings","text-btn")}
      </div>
    </div>
  </div>`;

export const labMarkup=()=>`
  <header class="page-header"><h1>测试</h1><div class="toolbar">
    ${button("only-local","仅测本机","mic","subtle")}
    ${button("stop-tests","停止","stop","",'disabled')}
    ${button("run-tests","一键测试","play","primary")}
  </div></header>
  <div class="test-usage">
    <div id="estimate"></div>
    <div role="status" id="summary" class="secondary">未开始测试。云端调用可能计费，以腾讯云控制台及账单为准。</div>
  </div>
  <div class="page-scroll">
    <div class="page-inner lab-body">
      <section id="local-check">
        <div class="section-header"><div class="row gap12"><h2>本地设备</h2><span id="local-state">${statusHtml("pending")}</span></div>
          <div class="toolbar">${button("privacy","麦克风权限","external","text-btn")}${ib("refresh-devices","刷新设备列表","reset")}</div>
        </div>
        <div class="form-grid">
          <label class="field"><span>麦克风</span><select id="test-input"><option value="">系统默认</option></select><small id="input-info">尚未读取设备参数</small></label>
          <label class="field"><span>扬声器</span><select id="test-output"><option value="">系统默认</option></select><small id="output-info">尚未读取设备参数</small></label>
        </div>
        <div class="scope"><canvas id="local-wave" aria-label="本地采集波形"></canvas>
          <div class="levels"><span id="local-rms">RMS　—</span><span id="local-peak">峰值　—</span>
          <span id="local-signal">尚未采集</span></div></div>
        <div class="row gap8 wrap">
          ${button("monitor","实时监控","wave","small")}
          ${button("local-tone","扬声器测试音","speaker","small")}
          ${switcher("earback","实时耳返")}
          <span id="local-advice" class="secondary" role="status">仅测本机不上传，采集时请对着麦克风说话。</span>
        </div>
        <p id="output-test">播放设备尚未验证。通过输出回调后，仍需自己确认是否听到声音。</p>
        <div class="sample-line">
          <div><h3>共用语音样本</h3><p id="sample">暂无样本，请录约 3 秒中文，或导入不超过 60 秒的 WAV。</p></div>
          <div class="toolbar wrap">
            ${button("record","录 3 秒","mic","small")}
            ${button("choose-file","导入 WAV","upload","small")}
            <input type="file" id="wav" accept=".wav,audio/wav" hidden>
            ${button("sample-play","回放","play","small",'disabled')}
          </div>
        </div>
        <p>上传格式：16 kHz · 单声道 · PCM16；非实时接口使用 WAV。测试前未录入样本则跳过相应识别项，不会上传自检时的声音。</p>
      </section>
      <section>
        <div class="section-header"><h2>腾讯云 <small>9 项</small></h2>
          <div class="toolbar"><span id="selected-count" class="secondary"></span>${button("uncheck","清除选择","","text-btn")}</div></div>
        <details id="synth-options" class="more">
          <summary>${icon("right",14)}合成参数 <span id="synth-preview"></span></summary>
          <div class="form-grid">
            <label class="field"><span>共用试听文字</span><input id="test-text" maxlength="150" value="${defaultText}" autocomplete="off"></label>
            <label class="field"><span>传输接口（与计费档位无关）</span><select id="test-transport">${options(Object.entries(transports))}</select></label>
          </div><p>默认三档使用相同接口和采样率。切换 WS 或 WSv2 需要 AppID。</p>
        </details>
        ${services.slice(0,9).map(cloudRow).join("")}
        <p>翻译、直播流任务和大模型音色需手动选择。通过不代表免费，资源包和后付费状态以控制台为准。</p>
      </section>
      <section><div class="section-header"><h2>模型网关</h2></div>
        ${cloudRow(services[9],9)}
      </section>
    </div>
  </div>`;

interface RecordRow {status:Status;ms?:number;detail?:Dict;at?:string;events:Dict;input?:Dict;network?:string;auth?:string;}
async function base64(file:File,limit:number){
  if(!file.size||file.size>limit)throw new Error("文件为空或超过大小上限，请换用更短的样本。");
  const bytes=new Uint8Array(await file.arrayBuffer());let s="";
  for(let i=0;i<bytes.length;i+=32768)s+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(s);
}
function guidance(s:Status,id:string){
  if(s==="unconfigured")return ["flash","translate","realtime"].includes(id)?"检查 AppID 与同一组 SecretId、SecretKey。":id==="model"?"先保存 Base URL 和模型 ID。":"请检查本项所需的凭据。";
  if(s==="pending")return "尚未测试。";
  if(s==="skipped")return "请检查输入条件，按需单测。";
  if(s==="cancelled")return id==="file"?"已停止本机等待，已提交的云端任务不会自动取消。":"取消不会撤回已发送的请求。";
  if(s==="passed")return isTts(id)?"点击试听，单独确认输出设备。":"已取得有效业务结果。";
  if(s==="failed")return "根据上面的错误检查配置。不会自动重发或切换计费档位。";
  return "";
}
const facts=(pairs:(string|number|undefined|null|false)[][])=>pairs.filter(([,v])=>v!==null&&v!==undefined&&v!==""&&v!==false).map(([k,v])=>`<div><span>${esc(k)}</span>${esc(v)}</div>`).join("");
const ms=(v:unknown)=>isValue(v)?show(v,1)+" ms":"—";
const labels:Dict={queued:"排队中",waiting:"等待中",processing:"处理中",submitted:"已提交",closed:"已关闭",close_failed:"关闭失败",running:"运行中","0":"排队中","1":"处理中","2":"已完成","3":"失败"};
export class Lab {
  private cfg:Dict={};
  private devices:Devices={inputs:[],outputs:[]};
  private records:Record<string,RecordRow>={};
  private sampleMs:number|null=null;
  private sampleName="";
  private incomingName="";
  private localStatus:Status="pending";
  private checked:string[]=[];
  private afterLocal:Dict|null=null;
  private aborted=false;
  private playingError=false;
  private spent=false;
  private stopWait:(()=>void)|null=null;
  private asyncTask="";
  busy="" as ""|"local"|"play"|"tests";
  onSample:(ok:boolean)=>void=()=>{};
  onDevices:()=>unknown=()=>{};
  onSettings:()=>void=()=>{};
  init(){
    task("#refresh-devices",()=>this.onDevices());
    task("#privacy",()=>dispatch("open_privacy"));
    task("#run-tests",()=>this.run(this.ids(),true));
    task("#only-local",()=>this.local("check"));
    task("#monitor",()=>this.local("monitor"));
    task("#record",()=>this.local("record"));
    task("#local-tone",()=>this.play("local_tone"));
    task("#sample-play",()=>this.play("local_play"));
    task("#choose-file",()=>input("wav").click());
    task("#stop-tests",()=>this.stop());
    task("#uncheck",()=>{for(const cb of $$<HTMLInputElement>(".choice"))cb.checked=false;this.estimate();});
    task("#callback-import",()=>input("callback-file").click());
    input("callback-file").addEventListener("change",()=>{void this.callback().catch(e=>set("#callback-info",safeError(e)));});
    input("wav").addEventListener("change",()=>{void this.importWav().catch(e=>notify(e));});
    input("earback").addEventListener("change",async()=>{
      const f=input("earback");
      if(f.checked&&!await confirmAction("请先佩戴耳机","实时耳返会将麦克风声音送往所选扬声器。外放可能产生啸叫，请在佩戴耳机后开启。","我已戴耳机"))f.checked=false;
    });
    for(const f of $$<HTMLInputElement>(".choice,#test-transport,#test-text,#file-url,#async-confirm,#natural-voice,#model-text")){
      f.addEventListener("input",()=>this.estimate());
    }
    for(const d of ["test-input","test-output"])input(d).addEventListener("change",()=>this.describeDevices());
    for(const [id] of services){
      task("#details-"+id,()=>this.expand(id,$("#extra-"+id).hidden));
      for(const act of ["run","retry"])task("#"+act+"-"+id,()=>this.run([id],false));
      if(isTts(id))task("#play-"+id,()=>this.play("test_play",id));
      if(sampleServices.includes(id))task("#change-"+id,()=>input("wav").click());
      task("#configure-"+id,()=>this.onSettings());
    }
    this.controls();this.estimate();
  }
  configure(v:Dict){
    this.cfg=v;
    this.setDevices(this.devices,false);
    const hasStream=!!(v.has_stream_url&&v.has_callback_url);
    input("async-confirm").checked=false;input("async-confirm").disabled=!hasStream;
    set("#async-hint",hasStream?"已配置直播流和回调。默认只验证列表权限，不创建计费流任务。":"未配置直播流或公网回调，只能验证任务列表权限。");
    this.estimate();
  }
  setDevices(d:Devices,preserve=true){
    this.devices=d;
    for(const [side,list] of [["input",d.inputs],["output",d.outputs]] as const){
      const el=$<HTMLSelectElement>("#test-"+side);
      deviceOptions(el,list,(preserve?el.value:this.cfg[side+"_device"])||"");
    }
    this.describeDevices();
  }
  private describeDevices(){
    for(const [side,list] of [["input",this.devices.inputs],["output",this.devices.outputs]] as const){
      const id=input("test-"+side).value;
      const d=list.find(item=>id?item.id===id:item.isDefault);
      set("#"+side+"-info",d?(d.error?safeError(d.error):`原生 ${d.rate} Hz · ${d.channels} 声道 · ${d.format}`):list.length?"未找到当前设备":"未检测到设备或尚未刷新");
    }
  }
  private ids(){return $$<HTMLInputElement>(".choice:checked").map(f=>f.dataset.id!);}
  private selection(){return {input_device:input("test-input").value,output_device:input("test-output").value};}
  private transport(){return input("test-transport").value;}
  private options(ids:string[]){
    const o:Dict={ids,...this.selection(),transport:this.transport(),text:input("test-text").value.trim()||defaultText,
      prompt:input("model-text").value.trim()||prompt,async_confirm:ids.includes("async")&&input("async-confirm").checked};
    if(ids.includes("file"))o.file_url=input("file-url").value.trim();
    if(ids.includes("tts_natural")&&(ids.length===1||input("natural-voice").value==="402000"))o.voice_type=Number(input("natural-voice").value);
    return o;
  }
  private cost(ids:string[]){
    const o=this.options(ids);
    const ready=ids.filter(id=>configured(id,this.cfg,o.transport));
    const est=estimate(ready,this.sampleMs,Object.fromEntries(ready.map(id=>[id,o.text])),!!o.file_url,o.async_confirm);
    const s=[`已选 ${ids.length} 项，预计 ${est.count} 次业务测试`];
    if(est.fileCount)s.push(this.sampleMs===null?"缺少样本，相关项跳过":`上传「${this.sampleName}」${est.fileCount} 次，合计约 ${show(est.audio,1)} 秒`);
    if(est.url)s.push("由腾讯云拉取公网录音，时长未知");
    if(est.voiceCount)s.push(`合成 ${est.voiceCount} 次，共 ${est.chars} 字符`);
    if(ready.includes("async"))s.push(est.streamSeconds?"直播流约 30 秒，关闭失败可能继续计费":"异步仅查列表");
    if(est.model)s.push(`模型 1 次，输入 ${Array.from(o.prompt).length} 字符`);
    if(ready.length!==ids.length)s.push(`${ids.length-ready.length} 项未配置`);
    return s.join(" · ");
  }
  private estimate(){
    const ids=this.ids(),o=this.options(ids),transport=transports[o.transport];
    set("#estimate",this.cost(ids));
    set("#selected-count","已选 "+ids.filter(x=>x!=="model").length+"/9");
    set("#synth-preview",transport+" · "+(this.cfg.sample_rate??16000)/1000+" kHz · "+o.text);
    for(const [id] of services){
      if(isTts(id)){
        const vid=id==="tts_natural"?Number(input("natural-voice").value):voiceIds[id];
        set("#hint-"+id,voiceName(vid)+" · "+vid+" · "+transport);
      }
      if(!this.records[id]||["unconfigured","pending"].includes(this.records[id].status)){
        this.records[id]={status:configured(id,this.cfg,o.transport)?"pending":"unconfigured",events:{}};
      }
      this.paintRow(id);
    }
  }
  private expand(id:string,open:boolean){
    visible("#extra-"+id,open);
    const b=$("#details-"+id);b.setAttribute("aria-expanded",String(open));b.innerHTML=icon(open?"up":"down");
    b.setAttribute("aria-label",(open?"收起":"展开")+serviceMap[id]+"详情");
    b.title=b.getAttribute("aria-label")!;
  }
  private controls(){
    const active=!!this.busy;
    input("stop-tests").disabled=!active;
    for(const el of $$<HTMLInputElement>("#tests button:not([id^=details]):not(#stop-tests):not(#privacy),#tests input,#tests select"))el.disabled=active;
    for(const [id] of services)if(isTts(id))input("play-"+id).disabled=active||!this.records[id]?.detail?.playable;
    input("sample-play").disabled=active||this.sampleMs===null;
    input("async-confirm").disabled=active||!this.cfg.has_stream_url||!this.cfg.has_callback_url;
  }
  private setBusy(op:typeof this.busy){this.busy=op;this.controls();}
  private async importWav(){
    if(this.busy)return;
    const f=input("wav").files?.[0];input("wav").value="";if(!f)return;
    this.incomingName=f.name;
    try{
      const data=await dispatch("wav_import",{base64:await base64(f,15000000)});
      this.setSample(f.name,data.seconds);notify("已导入本地 WAV，尚未上传。");
    }finally{this.incomingName="";}
  }
  private setSample(label:string,seconds:number){
    this.sampleMs=seconds*1000;this.sampleName=label;
    set("#sample",label+" · "+show(seconds,2)+" 秒 · 仅本次运行");
    this.controls();this.estimate();this.onSample(true);
  }
  private async callback(){
    const f=input("callback-file").files?.[0];input("callback-file").value="";if(!f)return;
    const id=input("callback-task").value.trim();
    if(!/^\d+$/.test(id)||!Number.isSafeInteger(Number(id))||Number(id)<=0)throw new Error("请提供有效数字 TaskId。");
    if(this.asyncTask&&this.asyncTask!==id)throw new Error("TaskId 与本次直播流任务不匹配。");
    const checksum=input("callback-sum").value.trim();input("callback-sum").value="";
    const r=await dispatch("callback_validate",{task_id:Number(id),checksum,callback_body:await base64(f,6000000)});
    set("#callback-info",`TaskId ${id} · ${r.verified?"验签通过":"未完成验签"} · 有效文字 ${show(r.characters)} 字`);
    if(this.asyncTask===id&&r.verified&&r.characters>0&&this.records.async.status==="partial"&&this.records.async.detail?.taskId){
      this.records.async.status="passed";this.records.async.detail.detail="已收到匹配任务的有效识别回调，原始正文验签通过。";
      this.paintRow("async");this.summary();
    }
  }

  private async local(kind:"check"|"record"|"monitor",next:Dict|null=null){
    if(this.busy)return;
    this.afterLocal=next;this.aborted=false;
    this.localStatus="running";$("#local-state").innerHTML=statusHtml("running");
    set("#local-advice",kind==="record"?"请说一句话，3 秒后自动保存到内存。":kind==="monitor"?"实时采集，最长 45 秒。":"采集 3 秒，请对着麦克风说话。");
    this.setBusy("local");
    const monitor=input("earback").checked;
    this.incomingName=kind==="record"?"临时录音":"";
    try{await dispatch(kind==="record"?"local_record":"local_start",{...this.selection(),seconds:kind==="monitor"?45:3,monitor});}
    catch(e){
      this.localStatus="failed";$("#local-state").innerHTML=statusHtml("failed");set("#local-advice",safeError(e));
      this.finishLocal();if(!next)throw e;
    }
  }
  private finishLocal(){
    const next=this.afterLocal;this.afterLocal=null;this.incomingName="";
    this.setBusy("");this.resolveStop();
    if(next&&!this.aborted)void this.cloud(next).catch(e=>notify(e));
    else this.summary();
  }
  private async play(action:string,id?:string){
    if(this.busy)return;
    this.playingError=false;this.aborted=false;
    this.setBusy("play");set("#output-test","正在向输出设备送播…");
    try{await dispatch(action,{...this.selection(),id});}
    catch(e){this.setBusy("");set("#output-test",safeError(e));throw e;}
  }
  async run(ids:string[],local=false){
    if(this.busy)return;
    const o=this.options(ids);
    if(!ids.length&&!local)return notify("请先勾选测试项。");
    const name=ids.map(id=>serviceMap[id]).join("、");
    if(ids.length){
      const info=[name,this.cost(ids),local?"开始前在本机采集 3 秒自检，这段声音不会上传。":"",
        ids.includes("tts_natural")&&o.voice_type===402000?"已选超自然 2.0 云晓芙，请确认资源包版本。":"",
        o.async_confirm?"直播流可能持续计费。确认后将创建任务，并在约 30 秒后尝试关闭。":"",
        "只调用已配置项目，可能计费。未确认的资源包不代表免费。"].filter(Boolean);
      if(!await confirmAction(local?"确认一键测试？":"确认单项测试？",info.join("\n"),"开始测试"))return;
    }
    if(this.busy)return;
    this.checked=local?["local",...ids]:ids.slice();
    this.aborted=false;this.spent=true;
    for(const id of ids){
      this.records[id]={status:"pending",events:{},input:{transport:o.transport,voice_type:id==="tts_natural"?(o.voice_type??502001):voiceIds[id]}};
      this.paintRow(id);
    }
    if(ids.includes("file"))input("file-url").value="";
    if(ids.includes("async")){
      this.asyncTask="";input("callback-task").value="";set("#callback-info","等待匹配的任务回调。");
    }
    if(local)await this.local("check",ids.length?o:null);
    else await this.cloud(o);
  }
  private async cloud(payload:Dict){
    if(this.aborted)return;
    this.setBusy("tests");this.summary();
    try{await dispatch("test_start",payload);}
    catch(e){
      for(const id of payload.ids){
        this.records[id]={status:"failed",detail:{detail:safeError(e)},events:{}};this.paintRow(id);
      }
      this.setBusy("");this.summary();throw e;
    }
  }
  private resolveStop(){this.stopWait?.();this.stopWait=null;}
  async stop(){
    if(!this.busy)return;
    this.aborted=true;this.afterLocal=null;
    const type=this.busy;
    const stopped=new Promise<void>(resolve=>this.stopWait=resolve);
    try{
      const result=await dispatch(type==="tests"?"test_stop":type==="local"?"local_stop":"stop");
      if(result?.stopping&&this.busy)await Promise.race([stopped,new Promise<void>(resolve=>setTimeout(resolve,2300))]);
      if(!result?.stopping)this.setBusy("");
      if(!this.busy)this.markCancelled();
      else notify("已请求停止，正在等待本地资源释放。");
    }finally{this.resolveStop();}
  }
  private markCancelled(){
    for(const id of this.checked){
      if(id==="local")continue;
      const rec=this.records[id];
      if(rec&&["pending","running"].includes(rec.status)){rec.status="cancelled";this.paintRow(id);}
    }
    this.summary();
  }
  private summary(){
    if(!this.spent)return;
    const states=this.checked.map(k=>k==="local"?this.localStatus:this.records[k]?.status);
    const n=(s:Status)=>states.filter(v=>v===s).length;
    const unverified=states.length-n("passed")-n("failed");
    set("#summary",`${this.busy?"进行中":"本轮"} · 通过 ${n("passed")}　失败 ${n("failed")}　未完整验证 ${unverified}（含部分通过 ${n("partial")}）　云端调用可能计费。`);
  }
  private paintRow(id:string){
    const rec=this.records[id];if(!rec)return;
    const {status,events,at}=rec;
    const d=rec.detail??{};
    const started=events["tts.sent"]??events["tts.request"]??events["translate.sent"]??events["asr.sent"]??events["asr.request"];
    const first=events["tts.first"]??events["translate.first"]??events["asr.first"];
    const finished=events["translate.final"]??events["asr.final"];
    const gap=(a:unknown,b:unknown)=>isValue(a)&&isValue(b)&&b>=a?b-a:undefined;
    const firstMs=d.firstMs??d.firstAudioMs??gap(started,first),finalMs=d.finalMs??gap(started,finished);
    $("#status-"+id).innerHTML=statusHtml(status);
    set("#time-"+id,ms(rec.ms));
    set("#run-"+id,["pending","unconfigured"].includes(status)?"单测":"重试");
    const playable=isTts(id)&&d.playable&&status==="passed";
    if(isTts(id)){
      input("play-"+id).disabled=!!this.busy||!playable;
      const vid=d.voiceType??rec.input?.voice_type??(id==="tts_natural"?Number(input("natural-voice").value):voiceIds[id]);
      const transport=d.transport??rec.input?.transport??this.transport();
      set("#hint-"+id,`${voiceName(vid)} · ${vid} · ${transports[transport==="wsv2"?"ws2":transport]??transport} · 首包 ${ms(firstMs)}`);
    }
    const verified=["passed","partial"].includes(status)&&!d.close_failed;
    const authErr=status==="failed"&&/签名|鉴权|未授权|认证|授权|401|403|accessdenied/i.test(String(d.detail));
    $("#checks-"+id).innerHTML=facts([["网络",verified||authErr||rec.network?"已响应":"未确认"],["鉴权",verified?"已通过":authErr?"未通过":"未确认"],["业务",statusText[status]],["上次",at]]);
    const items=[
      ["路由",d.route],["请求标识",d.requestId],["TaskId",d.taskId],["状态",labels[d.status]??d.status],
      ["运行任务数",d.runningCount],
      ["采样率",d.sampleRate?show(d.sampleRate)+" Hz":""],["样本数",d.samples],
      [isTts(id)?"合成首包":id==="translate"?"首译":"识别首字",isValue(firstMs)?ms(firstMs):""],
      ["定稿",isValue(finalMs)?ms(finalMs):""],["识别返回",d.finalOnly?"仅终稿":""]
    ];
    if(id==="flash"||id==="file"){
      const other=this.records[id==="flash"?"file":"flash"];
      if(isValue(other?.ms)&&isValue(rec.ms)&&status==="passed"&&other.status==="passed"){
        items.push([id==="flash"?"较普通版":"较极速版",rec.ms===other.ms?"相同":(rec.ms<other.ms?"快 ":"慢 ")+ms(Math.abs(other.ms-rec.ms))]);
      }
    }
    const note=typeof d.detail==="string"?safeError(d.detail):"";
    const detail=`<div class="result-facts">${facts(items)}</div>${d.text||d.translation?`<div class="translation"><div><small>${id==="translate"?"原文":"业务结果"}</small><p>${esc(d.text)}</p></div>${id==="translate"?`<div><small>译文</small><p>${esc(d.translation)}</p></div>`:""}</div>`:""}
      ${note?`<p>${esc(note)}</p>`:""}<p>${esc(guidance(status,id))}</p>`;
    $("#detail-"+id).innerHTML=detail;
    if(id==="model"&&at)set("#model-result",statusText[status]+" · "+at+"。测试会发送 1 条消息，可能计费。");
  }
  onEvent(e:LabEvent){
    if(e.type==="state"){
      if(e.channel==="sample"&&e.status==="ready"){this.setSample(this.incomingName||"本地样本",e.seconds);return;}
      if(e.channel==="local"&&e.status==="closed"&&this.busy==="local"){this.finishLocal();return;}
      if(e.channel==="player"&&e.status==="closed"&&this.busy==="play"&&!e.roundId){
        if(!this.playingError)set("#output-test",this.aborted?"已停止播放。":"设备回调完成。请确认是否听到声音。");
        this.setBusy("");this.resolveStop();return;
      }
      if(e.channel==="tests"&&e.status==="tests_done"){
        this.setBusy("");if(this.aborted)this.markCancelled();this.summary();this.resolveStop();
      }
      return;
    }
    if(e.type==="error"&&e.channel==="player"&&this.busy==="play"){
      this.playingError=true;set("#output-test",safeError(e.message));return;
    }
    if(e.type==="wave"&&this.busy==="local"){
      paintWave($<HTMLCanvasElement>("#local-wave"),e.wave);
      set("#local-rms",`RMS　${show(e.rms*100,1)}%`);set("#local-peak",`峰值　${show(e.peak*100,1)}%`);
      set("#local-signal",`${e.clipped?"过载削波":e.silent?"静音":"有信号"} · ${show(e.durationMs/1000,1)} 秒`);
      return;
    }
    if(e.type!=="test"&&e.type!=="test_event")return;
    const id=e.id;
    if(id==="local"){
      this.localStatus=normalizeStatus(e.status);$("#local-state").innerHTML=statusHtml(this.localStatus);
      if(this.localStatus!=="running")set("#local-advice",safeError(e.detail)+(isValue(e.ms)?" · "+ms(e.ms):""));
      this.summary();return;
    }
    if(!Object.hasOwn(this.records,id))return;
    const rec=this.records[id];
    if(e.type==="test_event"){
      if(this.aborted&&e.status!=="close_failed")return;
      if(isValue(e.ms)&&!Object.hasOwn(rec.events,e.name))rec.events[e.name]=e.ms;
      const d=rec.detail??={};
      for(const key of ["requestId","route","taskId","status","text","translation","detail"])if(e[key]!=null)d[key]=e[key];
      if(/\.(?:ready|upgraded|first|final|stable)$/.test(e.name)||e.name==="model_headers")rec.network="ok";
      if(e.status==="close_failed"){d.close_failed=true;this.expand("async",true);notify(d.detail||"关闭直播流未确认，请在腾讯云控制台检查对应 TaskId。",0);}
      if(id==="async"&&e.taskId){this.asyncTask=String(e.taskId);input("callback-task").value=this.asyncTask;}
    }else{
      rec.status=normalizeStatus(e.status);rec.ms=e.ms;
      const detail=typeof e.detail==="object"&&e.detail?e.detail:{detail:e.detail};
      rec.detail={...rec.detail,...detail};
      if(rec.status!=="running"){
        rec.at=new Date().toLocaleTimeString("zh-CN",{hour12:false});
        if(!Object.hasOwn(detail,"detail")&&rec.detail)delete rec.detail.detail;
      }
      if(this.checked.length===1||["translate","file","async"].includes(id)&&rec.status==="running"||["partial","failed"].includes(rec.status))this.expand(id,true);
    }
    this.paintRow(id);this.summary();
  }
}
