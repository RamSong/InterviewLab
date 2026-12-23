import { safeError, isValue, normalizeStatus, configured, voiceName, modeLabel, timeText, canSend, show } from "./domain.ts";
import type { Round, LabEvent, Dict } from "./domain.ts";
import { dispatch } from "./bridge.ts";
import { $, $$, icon, set, visible, input, button, ib, switcher, task, notify, paintWave, confirmAction, esc } from "./ui.ts";
import { Diagnostics, diagnosticsMarkup, states } from "./diag.ts";
export const homeMarkup=()=>`
  <section id="conversation" aria-label="对话">
    <header class="pane-header">
      <button id="current-config" class="text-btn" type="button" title="在设置中更改参数">
        <strong id="head-model">未配置模型</strong><i></i><span id="head-asr">实时识别</span><i></i><span id="head-voice">智瑜</span>${icon("down",14)}
      </button>${ib("new-session","新会话","new")}
    </header>
    <div id="messages" class="messages" role="log" aria-label="本次会话" aria-relevant="additions text"><p id="start-hint">输入文字，或按住说话开始测试。</p></div>
    <div id="compose-area">
      <div id="hold-hint" hidden><div class="row between"><strong id="hold-status">松开发送，上滑取消</strong><span id="hold-time"></span></div>
        <canvas id="ptt-wave" aria-label="麦克风波形"></canvas>
        <div class="row between"><span>实时识别音频上行后无法撤回</span><span id="hold-level"></span></div></div>
      <div id="compose-info">
        ${switcher("auto-read","自动朗读")}
        <div class="row gap8">
          ${button("use-sample","样本重测","file","text-btn",'hidden')}
          <span id="sending-status" role="status"></span>
          ${button("stop-turn","停止生成","stop","small",'hidden')}
        </div>
      </div>
      <div class="composer">
        <textarea id="prompt" rows="2" aria-label="输入文字" placeholder="输入消息…" autocomplete="off" spellcheck="false" maxlength="12000"></textarea>
        <div class="row between">
          ${button("hold","按住说话","mic","hold",'aria-keyshortcuts="Space"')}
          <div class="row gap8">${ib("voice-call","语音通话","phone","round-btn")}${ib("send","发送","send","primary round-btn")}</div>
        </div>
      </div>
    </div>
    <div class="call" id="call-panel" hidden>
      <div class="call-main">
        <span id="call-timer">00:00</span>
        <h2 id="call-state" role="status">正在连接</h2>
        <canvas id="call-wave" aria-label="实时麦克风波形"></canvas>
        <div id="captions"><p id="caption-user"></p><p id="caption-answer"></p></div>
      </div>
      <div class="call-footer">
        <p id="echo-hint">播报时暂停上行，打断后恢复聆听。</p>
        <div class="call-controls">
          ${button("mute-call","静音","mic","",'aria-pressed="false"')}
          ${button("interrupt-call","打断并说话","wave")}
          ${button("end-call","挂断","hangup","primary")}
        </div>
      </div>
    </div>
  </section>
  <div id="splitter" role="separator" aria-valuemin="34" aria-valuemax="66" aria-valuenow="50" tabindex="0" aria-label="拖动调整对话和诊断宽度" aria-orientation="vertical"><i></i></div>
  <aside id="diagnostics" aria-label="实时诊断">${diagnosticsMarkup()}</aside>`;
const setChannel=(row:Round,name:string,obj:Dict)=>{
  const old=row.channels[name]||{};
  const route=obj.route||old.route;
  row.channels[name]={...old,...obj,route};
};
function updatePhase(r:Round,e:LabEvent) {
  if(!isValue(e.ms)||!e.name)return;
  const item={name:e.name,ms:e.ms,requestId:e.requestId,connectionId:e.connectionId};
  const ix=r.events.findIndex(x=>x.name===e.name);
  if(ix<0)r.events.push(item);else r.events[ix]={...r.events[ix],ms:e.ms};
  r.events.sort((a,b)=>a.ms-b.ms);
  if(typeof e.streaming==="boolean")r.metrics.streaming=e.streaming;
  if(e.finalOnly||e.final_only)r.metrics.final_only=true;
  if(isValue(e.tokens))r.metrics.tokens=e.tokens;
  if(e.route)r.group.route=e.route;
  const known:Dict={mic_open:["microphone","connecting"],mic_first:["microphone","ready"],model_headers:["model","connected"],model_done:["model","closed"],player_first:["player","transferring"],player_done:["player","closed"]};
  if(known[e.name]){const [k,status]=known[e.name];setChannel(r,k,{status,route:e.route});}
}
function adjustSplitter(){
  const split=$("#splitter"),pad=$("#home");
  let pct=50;
  const apply=(v:number)=>{
    const min=Math.min(50,Math.max(34,30000/pad.clientWidth));
    pct=Math.min(100-min,Math.max(min,v));
    split.setAttribute("aria-valuenow",String(Math.round(pct)));
    pad.style.setProperty("--left",pct+"%");
  };
  split.addEventListener("pointerdown",e=>{split.setPointerCapture(e.pointerId);pad.classList.add("splitting");});
  split.addEventListener("pointermove",e=>{if(split.hasPointerCapture(e.pointerId))apply((e.clientX-pad.getBoundingClientRect().left)*100/pad.clientWidth);});
  split.addEventListener("lostpointercapture",()=>pad.classList.remove("splitting"));
  split.addEventListener("dblclick",()=>apply(50));
  split.addEventListener("keydown",e=>{
    if(e.key==="ArrowLeft"||e.key==="ArrowRight"||e.key==="Home"){
      e.preventDefault();apply(e.key==="Home"?50:pct+(e.key==="ArrowLeft"?-2:2));
    }
  });
  window.addEventListener("resize",()=>{if(pad.clientWidth)apply(pct);});
}
export class Home {
  diag=new Diagnostics();
  cfg:Dict={};
  busy="" as ""|"text"|"ptt"|"sample"|"call";
  private current="";
  private blocked=new Set<string>();
  private held=false;
  private heldPromise:Promise<unknown>|null=null;
  private callTimer=0;
  private callId="";
  private callState="";
  private muted=false;
  private closing=false;
  private cancelZone=false;
  private composing=false;
  private draft=$<HTMLTextAreaElement>("#prompt");
  private msgs=$("#messages");
  private lastCaption="";
  private nowCaption="";
  private autoDirty=false;
  onSettings:()=>void=()=>{};
  init(){
    this.diag.init();adjustSplitter();
    this.diag.onSelect=()=>this.highlight();
    task("#current-config",()=>this.onSettings());
    task("#new-session",async()=>{
      if(this.busy)return notify("请先停止生成或挂断。");
      if(this.diag.rows.length&&!await confirmAction("开始新会话？","将清空本次对话和诊断历史。如需留存，请先导出脱敏 JSON。","新会话"))return;
      await dispatch("new_session");
      this.current="";this.blocked.clear();this.diag.clear();
      for(const row of $$(".turn",this.msgs))row.remove();
      visible("#start-hint",true);this.draft.value="";this.draft.focus();this.adjustInput();
    });
    this.msgs.addEventListener("click",e=>{
      const container=(e.target as Element).closest<HTMLElement>(".turn");if(container)this.diag.select(container.dataset.id!);
    });
    this.msgs.addEventListener("keydown",e=>{
      if((e.key==="Enter"||e.key===" ")&&(e.target as HTMLElement).classList.contains("turn")){e.preventDefault();this.diag.select((e.target as HTMLElement).dataset.id!);}
    });
    task("#send",()=>this.submit("text"));
    task("#stop-turn",()=>this.stop());
    task("#voice-call",()=>this.call());
    task("#use-sample",async()=>{
      if(await confirmAction("使用本地样本重测？","当前样本会上传到腾讯云识别；如已配置模型，将发送识别结果。按当前自动朗读设置执行，可能计费。","重测"))await this.submit("sample");
    });
    task("#mute-call",()=>this.toggleMute());
    task("#interrupt-call",()=>this.interrupt());
    task("#end-call",()=>this.endCall());
    input("auto-read").addEventListener("change",()=>this.autoDirty=true);
    this.draft.addEventListener("compositionstart",()=>this.composing=true);
    this.draft.addEventListener("compositionend",()=>this.composing=false);
    this.draft.addEventListener("keydown",e=>{
      if(canSend(e,this.composing)){e.preventDefault();void this.submit("text").catch(err=>notify(err));}
    });
    this.draft.addEventListener("input",()=>this.adjustInput());
    const hold=$("#hold");
    const start=()=>{
      if(this.busy||this.held)return;
      this.held=true;this.cancelZone=false;this.indicateHold();
      this.heldPromise=this.submit("ptt").catch(e=>{this.held=false;this.indicateHold();notify(e);});
    };
    hold.addEventListener("pointerdown",e=>{
      if(!e.isPrimary||e.button!==0||this.busy)return;
      e.preventDefault();hold.setPointerCapture(e.pointerId);start();
    });
    hold.addEventListener("contextmenu",e=>e.preventDefault());
    const overZone=(e:PointerEvent)=>e.clientY<hold.getBoundingClientRect().top-42;
    hold.addEventListener("pointermove",e=>{
      if(!this.held||!hold.hasPointerCapture(e.pointerId))return;
      const zone=overZone(e);if(this.cancelZone!==zone){this.cancelZone=zone;this.indicateHold();}
    });
    hold.addEventListener("pointerup",e=>{if(e.isPrimary&&hold.hasPointerCapture(e.pointerId))this.release(overZone(e));});
    hold.addEventListener("pointercancel",()=>this.release(true));
    hold.addEventListener("lostpointercapture",()=>this.release(true));
    hold.addEventListener("keydown",e=>{if([" ","Enter"].includes(e.key)){e.preventDefault();if(!e.repeat)start();}});
    hold.addEventListener("keyup",e=>{if([" ","Enter"].includes(e.key)){e.preventDefault();this.release(false);}});
    hold.addEventListener("blur",()=>this.release(true));
    window.addEventListener("blur",()=>this.release(true));
    document.addEventListener("visibilitychange",()=>{if(document.hidden)this.release(true);});
    window.addEventListener("keydown",e=>{if(e.key==="Escape"&&this.held){e.preventDefault();this.release(true);}});
    this.controls();
  }
  configure(s:Dict){
    if(this.cfg.auto_read!==s.auto_read)this.autoDirty=false;
    this.cfg=s;
    set("#head-model",s.model||"未配置模型");
    set("#head-asr",s.asr_mode==="sentence"?"一句话识别":"实时识别");
    set("#head-voice",voiceName(s.voice_type));
    $("#current-config").title=[s.model||"未配置模型",s.engine,voiceName(s.voice_type),s.proxy==="system"?"系统代理":"直连","点击进入设置"].join(" · ");
    if(!this.autoDirty)input("auto-read").checked=!!s.auto_read;
    this.diag.configure(s);
  }
  setSample(ok:boolean){visible("#use-sample",ok);}
  private adjustInput(){
    this.draft.style.height="auto";this.draft.style.height=Math.min(104,Math.max(47,this.draft.scrollHeight))+"px";
    input("send").disabled=!!this.busy||!this.draft.value.trim();
  }
  private controls(){
    const busy=!!this.busy,call=this.busy==="call";
    visible("#messages",!call);visible("#compose-area",!call);visible("#call-panel",call);
    visible("#stop-turn",busy&&!call&&!this.held);
    input("hold").disabled=busy&&!this.held;
    for(const k of ["voice-call","use-sample","new-session","current-config","auto-read"])input(k).disabled=busy;
    if(!busy)set("#sending-status","");
    this.adjustInput();
  }
  private row(id:string,mode:string,text=""):Round {
    const previous=this.diag.rows.find(x=>x.id===id);if(previous)return previous;
    const r:Round={id,seq:this.diag.rows.length+1,mode,callId:this.callId,user:text,answer:"",status:"running",events:[],metrics:{},channels:{},group:{mode,engine:this.cfg.engine,asr_mode:this.cfg.asr_mode,model:this.cfg.model,voice_type:this.cfg.voice_type,proxy:this.cfg.proxy,sample_rate:this.cfg.sample_rate,speed:this.cfg.speed}};
    this.diag.rows.push(r);this.current=id;this.diag.selected="";this.diag.stage="";this.diag.compare=false;
    const row=document.createElement("article");
    row.className="turn";row.dataset.id=id;row.tabIndex=0;row.setAttribute("aria-label","第 "+r.seq+" 轮，点击查看诊断");
    row.innerHTML=`<div class="turn-user"><span></span></div><div class="turn-ai"><i>${icon("wave",15)}</i><span></span></div><div class="turn-error" hidden></div><div class="turn-meta"></div>`;
    this.msgs.append(row);visible("#start-hint",false);this.paintRow(r,true);this.highlight();
    this.diag.refresh();
    return r;
  }
  private paintRow(r:Round,focus=false){
    const row=this.msgs.children.item(r.seq) as HTMLElement|null;
    if(!row)return;
    const near=this.msgs.scrollHeight-this.msgs.scrollTop-this.msgs.clientHeight<80;
    $(".turn-user span",row).textContent=r.user||(r.status==="cancelled"?"已取消":r.status==="failed"?"未取得转写":r.mode==="sample"?"正在识别本地样本…":"正在聆听…");
    $(".turn-ai span",row).textContent=r.answer;
    $(".turn-ai",row).hidden=!r.answer;
    const err=$(".turn-error",row);err.hidden=!r.error;err.textContent=r.error||"";
    $(".turn-meta",row).textContent=["第 "+r.seq+" 轮",modeLabel(r.mode),voiceName(r.group.voice_type),r.status==="cancelled"?"已取消":r.status==="partial"?"部分完成":""].filter(Boolean).join(" · ");
    if(near||focus)this.msgs.scrollTop=this.msgs.scrollHeight;
  }
  private highlight(){for(const el of $$(".turn",this.msgs))el.setAttribute("aria-current",String(el.dataset.id===this.diag.row?.id));}
  private async submit(mode:"text"|"sample"|"ptt"){
    if(this.busy)return;
    const text=mode==="text"?this.draft.value.trim():"";
    if(mode==="text"&&!text)return;
    if(mode==="text"&&!configured("model",this.cfg))throw new Error("请在设置中填写 Base URL 和模型 ID，再发送文字。");
    if(mode!=="text"&&!configured(this.cfg.asr_mode,this.cfg))throw new Error(this.cfg.asr_mode==="sentence"?"请先配置腾讯云识别凭据。":"实时识别需要 AppID 和密钥。可在设置切换为一句话识别。");
    this.busy=mode;
    const id=crypto.randomUUID();this.current=id;
    const r=this.row(id,mode,text);this.controls();
    set("#sending-status",mode==="text"?"请求中":mode==="sample"?"识别中":"");
    try{
      await dispatch(mode==="text"?"turn_text":mode==="sample"?"turn_sample":"ptt_start",{text,auto_read:input("auto-read").checked,roundId:id});
      if(mode==="text"&&this.draft.value.trim()===text){this.draft.value="";this.adjustInput();}
    }catch(e){
      r.error=safeError(e);r.status="failed";r.closed=true;
      this.paintRow(r);this.diag.render();this.finish();throw e;
    }
  }
  private indicateHold(){
    visible("#hold-hint",this.held);$("#hold").classList.toggle("pressed",this.held);
    $("#hold-hint").classList.toggle("cancel-zone",this.cancelZone);
    set("#hold-status",this.cancelZone?"松开取消，不提交给模型":"松开发送，上滑取消");
    if(this.held){set("#hold-time","00:00");set("#hold-level","");paintWave($<HTMLCanvasElement>("#ptt-wave"),[]);}
  }
  private release(cancel:boolean){
    if(!this.held)return;
    this.held=false;this.indicateHold();this.controls();
    const id=this.current;
    if(cancel)this.blocked.add(id);
    set("#sending-status",cancel?"取消中":"识别中");
    void this.heldPromise?.then(async()=>{
      if(this.busy==="ptt"&&id===this.current)await dispatch(cancel?"ptt_cancel":"ptt_finish");
    }).catch(e=>notify(e));
  }
  private async stop(){
    if(this.held){this.release(true);return;}
    if(this.busy==="call")return this.endCall();
    if(!this.busy)return;
    this.blocked.add(this.current);
    if(!(await dispatch("stop"))?.stopping)this.finish();
  }
  private finish(){
    clearInterval(this.callTimer);this.callId="";this.callState="";this.closing=false;this.muted=false;
    this.busy="";this.held=false;this.heldPromise=null;this.current="";
    this.indicateHold();this.controls();
    if(this.diag.rows.length)this.msgs.scrollTop=this.msgs.scrollHeight;
  }
  private async call(){
    if(this.busy)return;
    if(!configured(this.cfg.asr_mode,this.cfg))return notify("请先配置对应识别凭据；没有 AppID 时可切换为一句话识别。");
    if(this.cfg.auto_interrupt&&!await confirmAction("已启用人声自动打断","仅限耳机环境。外放可能导致自问自答。如正在使用外放，请在设置中关闭自动打断。","我正在戴耳机"))return;
    this.busy="call";this.current="";this.muted=false;this.closing=false;
    this.callState="connecting";this.lastCaption="";this.nowCaption="";
    this.controls();this.showCall();this.captions();set("#call-timer","00:00");
    paintWave($<HTMLCanvasElement>("#call-wave"),[]);
    const start=performance.now();
    this.callTimer=window.setInterval(()=>set("#call-timer",timeText(performance.now()-start)),250);
    try{await dispatch("call_start",{roundId:crypto.randomUUID()});}
    catch(e){this.finish();throw e;}
  }
  private showCall(){
    set("#call-state",this.closing?"正在挂断":this.muted?"已静音":states[this.callState]||"通话中");
    set("#echo-hint",this.muted?"暂停上传麦克风数据。":configured("model",this.cfg)?"播报时暂停上行，打断后恢复聆听。":"仅转写 · 未配置文本模型");
    $("#mute-call").innerHTML=icon(this.muted?"mute":"mic")+(this.muted?"解除静音":"静音");
    $("#mute-call").setAttribute("aria-pressed",String(this.muted));
    for(const k of ["mute-call","interrupt-call","end-call"])input(k).disabled=this.closing;
    if(this.muted)paintWave($<HTMLCanvasElement>("#call-wave"),[]);
  }
  private captions(){
    set("#caption-user",this.lastCaption);set("#caption-answer",this.nowCaption);
    const cap=$("#captions");cap.scrollTop=cap.scrollHeight;
  }
  private async toggleMute(){
    if(this.closing)return;
    const muted=!this.muted;
    if(muted&&this.current)this.blocked.add(this.current);
    const data=await dispatch("call_mute",{muted});
    this.muted=data.muted;this.showCall();
  }
  private async interrupt(){
    if(this.closing)return;
    if(this.current)this.blocked.add(this.current);
    await dispatch("call_interrupt");this.muted=false;this.showCall();
  }
  private async endCall(){
    if(this.closing||this.busy!=="call")return;
    this.closing=true;this.showCall();
    if(this.current)this.blocked.add(this.current);
    try{if(!(await dispatch("call_stop"))?.stopping)this.finish();}
    catch(e){this.closing=false;this.showCall();throw e;}
  }
  onEvent(e:LabEvent){
    const id=e.roundId;
    if(e.type==="state"&&e.channel==="call"&&this.busy==="call"&&!id){
      if(e.sessionId)this.callId=e.sessionId;
      if(e.status==="closed"){this.finish();return;}
      if(e.status==="listening"||e.status==="muted")this.current="";
      this.callState=e.status;this.muted=e.status==="muted";this.showCall();return;
    }
    if(e.type==="state"&&e.channel==="turn"&&e.status==="closed"&&id===this.current){this.finish();return;}
    if(e.type==="wave"&&this.busy&&!this.muted&&!this.closing&&(!id||id===this.current)){
      if(this.busy==="call"||this.held)paintWave($<HTMLCanvasElement>(this.busy==="call"?"#call-wave":"#ptt-wave"),e.wave);
      if(this.held){set("#hold-time",timeText(e.durationMs??0));set("#hold-level",e.clipped?"信号削波":e.silent?"静音":("峰值 "+show(e.peak*100)+"%"));}
      const row=this.diag.rows.find(x=>x.id===this.current);
      if(row&&isValue(e.dropped))row.metrics.dropped=e.dropped;
      return;
    }
    if(!id){
      if(e.type==="error"&&this.busy)notify(e.message);
      return;
    }
    let r=this.diag.rows.find(x=>x.id===id);
    if(!r&&this.busy==="call"&&e.type==="state"&&e.channel==="call"&&e.status==="speaking"&&!this.closing){
      r=this.row(id,"call");this.lastCaption="";this.nowCaption="";this.captions();
    }
    if(!r||r.closed||(this.blocked.has(id)&&e.type!=="round"))return;
    if(e.type==="phase"){
      updatePhase(r,e);
      if(e.name==="player_first"&&this.busy==="call"){this.callState="playing";this.showCall();}
      if(this.busy!=="call"&&id===this.current){
        if(e.name==="model_req")set("#sending-status","等待回复");
        if(e.name==="model_first")set("#sending-status","生成中");
        if(e.name==="player_first")set("#sending-status","播报中");
      }
    }else if(e.type==="state"){
      if(e.channel==="call"){this.callState=e.status;this.showCall();}
      else if(e.channel&&e.channel!=="turn")setChannel(r,e.channel,e);
    }else if(e.type==="transcript"){
      r.user=String(e.text??"");if(this.busy==="call"){this.lastCaption=r.user;this.captions();}
      this.paintRow(r);return;
    }else if(e.type==="model"){
      if(typeof e.delta==="string")r.answer+=e.delta;
      else if(typeof e.text==="string")r.answer=e.text;
      if(this.busy==="call"){this.nowCaption=r.answer;this.captions();}
      this.paintRow(r);return;
    }else if(e.type==="error"){
      const error=safeError(e.message);r.error=[r.error,error].filter(Boolean).join("；");
      if(e.channel)setChannel(r,e.channel,{status:"error",error});
      if(this.busy==="call")notify(error);this.paintRow(r);
    }else if(e.type==="round"){
      for(const [name,ms] of Object.entries(e.points??{}))updatePhase(r,{type:"phase",name,ms});
      Object.assign(r.metrics,e.metrics);Object.assign(r.group,e.group);r.callId=r.group.session_id??r.callId;
      r.status=this.blocked.has(id)?"cancelled":normalizeStatus(e.status);
      if(r.error&&r.status==="passed")r.status="partial";
      if(r.group.asr_mode==="sentence"&&r.events.some(x=>x.name==="asr_final"))r.metrics.final_only=true;
      r.closed=true;
      for(const c of Object.values(r.channels))if(!c.error&&c.status!=="unconfigured")c.status="closed";
      this.paintRow(r);
      if(this.busy==="call"&&this.current===id)this.current="";
    }
    this.diag.refresh();
  }
}
