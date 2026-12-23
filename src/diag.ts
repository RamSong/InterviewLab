import { groupLabel, grouped, metricDefs, pair, phaseNames, safeSummary, show, isValue, safeError } from "./domain.ts";
import type { Dict, Round } from "./domain.ts";
import { $, set, esc, ib, icon, task, notify, confirmAction, options, visible } from "./ui.ts";
export const states: Record<string,string>={
  idle:"未启用",unconfigured:"未配置",pending:"等待",connecting:"建连中",connected:"已连接",ready:"就绪",
  busy:"处理中",working:"处理中",transferring:"传输中",streaming:"传输中",reconnecting:"重连中",error:"异常",failed:"异常",
  closed:"已关闭",listening:"正在聆听",speaking:"正在识别",replying:"正在回复",muted:"已静音",interrupting:"正在打断",playing:"播报中，点击打断",
};
const routes:Record<string,string>={direct:"直连",system:"系统代理",proxy:"代理",bypass:"直连（绕过）"};
const channels:Record<string,string>={microphone:"麦克风",asr:"语音识别",model:"模型 HTTP/SSE",tts:"语音合成",player:"播放设备",translate:"翻译"};
const timelineKeys=["mic_start","asr_connect","asr_ready","asr_first","asr_final","model_first","model_done","tts_connect","tts_first","local_play"];
export const diagnosticsMarkup=()=>`
  <header class="pane-header">
    <h2>实时诊断</h2>
    <div class="toolbar"><select id="review" aria-label="选择查看轮次"><option>当前轮</option></select>
      ${ib("copy","复制脱敏摘要","copy")}${ib("export","导出脱敏 JSON","download")}</div>
  </header>
  <div class="diag-scroll">
    <div id="diag-context" hidden><span id="group-label"></span><button id="compare" class="small subtle" type="button">${icon("cmp",15)}对比上轮</button></div>
    <div id="metrics"></div>
    <div id="compare-area" hidden></div>
    <div id="diag-note"></div>
    <div class="diag-section">
      <div class="section-header"><h3>通道状态</h3><span id="route-hint"></span></div>
      <div id="channels"></div>
    </div>
    <div class="diag-section">
      <div class="section-header"><h3>耗时分布</h3><span id="elapsed"></span></div>
      <div id="timeline"></div>
      <div id="phase-info" role="status" hidden></div>
    </div>
    <div class="diag-section">
      <div class="section-header"><h3>同配置统计</h3><div class="row gap8"><span id="counts"></span>${ib("reset-stats","重置统计","reset")}</div></div>
      <div class="table-wrap"><table><thead><tr><th>指标 / ms</th><th>本轮</th><th>平均</th><th>P50</th><th>P95</th><th>样本数</th></tr></thead>
      <tbody id="numbers"></tbody></table></div>
      <p id="throughput"></p><p>仅统计成功轮次。首声取播放回调时间，非扬声器实测。</p>
    </div>
    <details id="events" class="more"><summary>${icon("right",14)}事件明细 <span id="event-count"></span></summary><div id="raw-events"></div></details>
  </div>`;
export class Diagnostics {
  rows:Round[]=[];
  selected="";
  compare=false;
  stage="";
  resetBefore=0;
  onSelect:()=>void=()=>{};
  private config:Dict={};
  private panel=$("#diagnostics");
  private tick=0;
  get row(){return this.rows.find(x=>x.id===this.selected)??this.rows.at(-1);}
  init(){
    $("#review").addEventListener("change",()=>this.select(inputValue("#review")));
    task("#compare",()=>{this.compare=!this.compare;this.render();});
    task("#copy",async()=>{
      if(!this.row)return notify("还没有可复制的轮次。");
      const summary=safeSummary([this.row]);
      const text=`语音诊断 · 第 ${this.row.seq} 轮\n${metricDefs.map(([key,label])=>[label,summary.rounds[0].metrics[key]]).filter(([,v])=>isValue(v)).map(([label,v])=>label+"："+v+" ms").join("\n")}\n${summary.note}`;
      await navigator.clipboard.writeText(text);notify("已复制本轮摘要，不包含会话内容。");
    });
    task("#export",()=>{
      if(!this.rows.length)return notify("还没有可导出的轮次。");
      const payload=JSON.stringify(safeSummary(this.rows),null,2);
      const file=new Blob([payload],{type:"application/json"});
      const url=URL.createObjectURL(file);
      const a=document.createElement("a");a.href=url;a.download="InterviewLab-diagnostics-"+new Date().toISOString().replace(/[:.]/g,"-")+".json";
      document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),20000);
      notify("已请求导出脱敏 JSON，请在下载目录确认。");
    });
    task("#reset-stats",async()=>{
      if(!this.rows.length)return notify("统计已经为空。");
      if(!await confirmAction("重置统计？","从下一轮起重新计算所有配置的平均值与分位数。会话、单轮指标和对比不受影响。","重置"))return;
      this.resetBefore=this.rows.at(-1)?.seq??0;this.render();
    });
    this.panel.addEventListener("click",event=>{
      const key=(event.target as Element).closest<HTMLElement>("[data-stage]")?.dataset.stage;
      if(!key)return;
      this.stage=this.stage===key?"":key;
      this.detail(this.row);
      if(this.stage)$("#phase-info").scrollIntoView({block:"nearest"});
    });
    this.render();
  }
  configure(cfg:Dict){this.config=cfg;this.render();}
  clear(){this.rows=[];this.selected="";this.resetBefore=0;this.stage="";this.compare=false;this.render();}
  select(id:string){this.selected=id;this.stage="";this.compare=false;this.render();this.onSelect();}
  refresh(){
    if(this.tick)return;
    this.tick=requestAnimationFrame(()=>{this.tick=0;this.render();});
  }
  render(){
    const r=this.row, prev=r?this.rows[this.rows.indexOf(r)-1]:undefined;
    const select=$<HTMLSelectElement>("#review");
    if(select.options.length!==this.rows.length+1||select.value!==this.selected){
      select.innerHTML=options([["","当前轮"],...this.rows.toReversed().map(x=>[x.id,"第 "+x.seq+" 轮"])],this.selected);
    }
    select.disabled=!this.rows.length;
    for(const id of ["copy","export","reset-stats"])$<HTMLButtonElement>("#"+id).disabled=!this.rows.length;
    visible("#diag-context",!!r);
    if(r){set("#group-label",groupLabel(r));$("#group-label").title=groupLabel(r);}
    visible("#compare",!!prev);
    set("#compare",this.compare?"收起对比":"对比上轮");
    const mainMetrics=metricDefs.slice(0,4);
    $("#metrics").innerHTML=mainMetrics.map(([key,label])=>{
      const value=pair(r,key).value;
      const finalLabel=key==="stop_to_sound"&&r?.mode==="text"?"停说到首声":label;
      return `<button class="metric" data-stage="${key}" type="button"><span>${finalLabel}</span><strong>${show(value,1)}<small>ms</small></strong></button>`;
    }).join("");
    visible("#compare-area",!!prev&&this.compare);
    if(prev&&r&&this.compare){
      const changes=mainMetrics.map(([key])=>{const a=pair(prev,key).value,b=pair(r,key).value;
        return `<span>${show(a,1)}<small>${isValue(a)&&isValue(b)?(b<a?"快 "+show(a-b,1)+" ms":b>a?"慢 "+show(b-a,1)+" ms":"相同"):"—"}</small></span>`;});
      $("#compare-area").innerHTML=`<p>对比第 ${prev.seq} 轮 · ${esc(groupLabel(prev))}</p><div class="comparison">${changes.join("")}</div>`;
    }
    const note=[];
    if(r?.mode==="text"||r?.mode==="sample")note.push("发送到首字 "+show(pair(r,"send_to_first").value)+" ms","发送到首声 "+show(pair(r,"send_to_sound").value)+" ms");
    if(r?.mode==="ptt")note.push("松手到首声 "+show(pair(r,"ptt_to_sound").value)+" ms");
    if(r?.metrics.start_basis&&r.metrics.start_basis!=="最后人声帧")note.push(r.metrics.start_basis);
    if(r?.metrics.streaming===false)note.push("非流式 JSON");
    if(r?.metrics.final_only)note.push("识别仅终稿");
    set("#diag-note",note.join(" · "));
    const route=r?.group.route;
    set("#route-hint",route?("本轮 · "+(routes[route]||safeError(route))):(this.config.proxy==="system"?"设置 · Windows 系统代理":"设置 · 直连"));
    $("#channels").innerHTML=Object.entries(channels).filter(([k])=>k!=="translate"||r?.channels.translate).map(([k,v])=>{
      const c=r?.channels[k]||{};
      const label=states[c.status]??"未启用",route=c.route?routes[c.route]??safeError(c.route):"";
      const ico=c.error||c.status==="error"?"warn":c.status==="ready"?"check":c.status==="transferring"?"wave":c.status==="connecting"?"clock":"circle";
      return `<div title="${esc([v,route,label,c.error?safeError(c.error):""].filter(Boolean).join(" · "))}"><span>${v}</span><b>${icon(ico,13)}${esc(label)}</b>${route?`<small>${esc(route)}</small>`:""}</div>`;
    }).join("");
    this.timeline(r);this.detail(r);
    const agg = r?grouped(r,this.rows,this.resetBefore):undefined;
    set("#counts",`成功 ${agg?.passed.length??0}　失败 ${agg?.failed??0}　取消 ${agg?.cancelled??0}${agg?.partial?"　部分 "+agg.partial:""}`);
    $("#numbers").innerHTML=metricDefs.map(([key,label],idx)=>{
      const current=pair(r,key).value,stat=agg?.stats(key);
      if(idx>3&&!isValue(current)&&!stat?.n)return "";
      const cells=[current,stat?.mean,stat?.p50,stat?.p95].map(v=>`<td>${show(v,1)}</td>`);
      return `<tr><th><button data-stage="${key}" class="text-btn" type="button">${label}</button></th>${cells.join("")}<td>${stat?.n??0}</td></tr>`;
    }).join("");
    const length=pair(r,"model_done").value;
    const rate=r?.metrics.tokens,showRate=isValue(length)&&length>0&&r?.answer;
    const extra:string[]=[];
    if(showRate&&r)extra.push("模型全程 · "+(isValue(rate)?show(rate*1000/length,1)+" token/s":show(Array.from(r.answer).length*1000/length,1)+" 可见字符/秒"));
    if(isValue(r?.metrics.dropped))extra.push("采集丢帧 "+show(r?.metrics.dropped));
    if(isValue(r?.metrics.underruns))extra.push("播放欠载 "+show(r?.metrics.underruns));
    set("#throughput",extra.join(" · "));
    set("#event-count",r?.events.length||"");
    $("#raw-events").innerHTML=r?`<p class="mono">轮次 ${esc(r.id)}${r.callId?" · 通话 "+esc(r.callId):""}</p>`+r.events.map(e=>`<div class="event-entry"><span>${show(e.ms)} ms</span><span>${esc(phaseNames[e.name]??e.name)}${e.requestId?`<small>${esc(e.requestId)}</small>`:""}</span></div>`).join("")+(r.error?`<p>${esc(safeError(r.error))}</p>`:""):"<p>暂无事件。</p>";
  }
  private detail(r?:Round){
    const key=this.stage,def=metricDefs.find(([k])=>k===key);
    visible("#phase-info",!!def);
    if(!def)return;
    const {start,end,value}=pair(r,key);
    const request=start?.requestId||end?.requestId;
    const conn=start?.connectionId||end?.connectionId;
    const name=(which:typeof start,fallback:string)=>esc(phaseNames[which?.name??fallback]??fallback)+" · "+show(which?.ms)+" ms";
    $("#phase-info").innerHTML=`<div class="section-header"><strong>${def[1]} · ${show(value,1)} ms</strong><button class="icon-button" data-stage="${key}" aria-label="关闭阶段详情">${icon("x",15)}</button></div><p>${name(start,def[2])} → ${name(end,def[3])}</p><p>请求标识：${esc(request||"—")}${conn?"<br>连接标识："+esc(conn):""}</p>${r?.error?`<p>本轮异常：${esc(safeError(r.error))}</p>`:""}`;
  }
  private timeline(r?:Round){
    const max=Math.max(0,...(r?.events??[]).map(e=>e.ms));
    const bars=timelineKeys.map(key=>({key,...pair(r,key)})).filter(x=>x.start&&x.end&&isValue(x.value));
    set("#elapsed",max?show(max)+" ms":"单位 ms");
    const axis=`<div class="axis">${[0,1,2,3,4].map(i=>`<span>${i===0?"0":max?show(max*i/4):""}</span>`).join("")}</div>`;
    $("#timeline").innerHTML=bars.length?bars.map(({key,start,end,value})=>{
      const def=metricDefs.find(([k])=>k===key)!;
      const left=(start!.ms/Math.max(max,1))*100,width=(end!.ms-start!.ms)/Math.max(max,1)*100;
      return `<button class="track" type="button" data-stage="${key}"><span>${def[1]}</span><span class="track-scale"><i style="left:${left}%;width:${width}%"></i></span><span>${show(value,1)}</span></button>`;
    }).join("")+axis:`<div class="empty-track">${[0,1,2,3,4].map(()=>"<i></i>").join("")}<span>${r?"等待阶段结束":"开始对话后显示时间线"}</span></div>`;
  }
}
function inputValue(id:string){return $<HTMLSelectElement>(id).value;}
