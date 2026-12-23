// Native Rust emits monotonic timestamps. All display and aggregation stay in memory.
export type Dict = Record<string, any>;
export type LabEvent = {type: string; roundId?: string} & Dict;
export type View = "home" | "tests" | "settings";
export type Status = "unconfigured"|"pending"|"running"|"partial"|"passed"|"failed"|"skipped"|"cancelled";
export const statusText: Record<Status, string> = {
  unconfigured:"未配置", pending:"待测", running:"运行中", partial:"部分通过", passed:"通过",
  failed:"失败", skipped:"跳过", cancelled:"已取消",
};
export function normalizeStatus(status:unknown): Status {
  const v=String(status??"").trim().toLowerCase();
  if(Object.hasOwn(statusText,v))return v as Status;
  const byName=Object.entries(statusText).find(([,s])=>s===v);
  if(byName)return byName[0] as Status;
  return ({ok:"passed",success:"passed",succeeded:"passed",pass:"passed",done:"passed",completed:"passed",
    error:"failed",fail:"failed",failure:"failed",cancel:"cancelled",canceled:"cancelled",interrupted:"cancelled",
    partial_success:"partial",start:"running",starting:"running",busy:"running",skip:"skipped",missing:"unconfigured"
  } as Record<string,Status>)[v]??"pending";
}
export const isTerminal=(status: Status)=>status!=="running"&&status!=="pending";
export const tiers = [
  ["101001", "智瑜", "通用 · 精品"], ["501004", "月华", "大模型"],
  ["502001", "智小柔", "超自然"], ["402000", "云晓芙", "超自然 2.0"]
] as const;
export const voiceName=(id:unknown)=> tiers.find(([value])=>value===String(id))?.[1]||String(id||"未选择");
export const transports:Record<string,string>={http:"TextToVoice",ws:"整句流式 WS",ws2:"增量流式 WSv2"};
export const services = [
  ["file","录音文件识别","创建任务 · 状态轮询"],
  ["translate","实时语音翻译","原文与译文 · WebSocket"],
  ["flash","录音文件识别极速版","上传 WAV · 同步返回"],
  ["async","语音流异步识别","直播流 · 回调验证"],
  ["realtime","实时语音识别","实时送帧 · WebSocket"],
  ["sentence","一句话识别","短音频 · 最长 60 秒"],
  ["tts_basic","通用语音合成","智瑜 · 101001"],
  ["tts_large","大模型语音合成","月华 · 501004"],
  ["tts_natural","超自然语音合成","智小柔 · 502001"],
  ["model","文本模型","Chat Completions · SSE"]
] as const;
export type Service = (typeof services)[number][0];
export const sampleServices = ["file","translate","flash","realtime","sentence"];
export const isTts = (id:string) => id.startsWith("tts_");
export const defaultText="你好，这是语音测试。";
export const defaults:Dict={
  app_id:"",asr_override:false,translate_override:false,tts_override:false,
  base_url:"",model:"",system_prompt:"",timeout_s:45,max_tokens:0,reasoning_effort:"",
  token_field:"max_tokens",input_device:"",output_device:"",asr_mode:"realtime",engine:"16k_zh",
  silence_ms:650,voice_type:101001,speed:0,volume:0,sample_rate:16000,auto_read:false,
  auto_interrupt:false,hotword_id:"",replace_text_id:"",source:"zh",target:"en",
  trans_model:"hunyuan-translation-lite",proxy:"direct",remember:false,
};
export const secretKeys = ["secret_id","secret_key","asr_secret_id","asr_secret_key",
  "translate_secret_id","translate_secret_key","tts_secret_id","tts_secret_key","api_key",
  "stream_url","callback_url","sign_token","base_url","system_prompt"];
export function publicSettings(input:Dict): Dict {
  const result={...defaults,...(input?.settings??input)};
  // Never keep a native credential returned by mistake or a signed URL in view state.
  for(const key of secretKeys) {
    result["has_"+key]=!!(result["has_"+key]||result[key]);
    delete result[key];
  }
  return result;
}
export function configured(id:string,s:Dict,transport="http"):boolean {
  if(id==="model") return !!((s.has_base_url||s.base_url)&&s.model);
  const service=isTts(id)?"tts":id==="translate"?"translate":"asr";
  const pre=s[service+"_override"]?service+"_":"";
  const requiresApp=["flash","realtime","translate"].includes(id)||(isTts(id)&&transport!=="http");
  return !!(s["has_"+pre+"secret_id"]&&s["has_"+pre+"secret_key"]&&(!requiresApp||s[pre+"app_id"]));
}
export function canSend(e:{key:string;isComposing:boolean;keyCode:number;shiftKey:boolean;repeat:boolean},composing=false) {
  return e.key==="Enter"&&!e.isComposing&&!composing&&e.keyCode!==229&&!e.shiftKey&&!e.repeat;
}
export function show(v:unknown,digits=0) {
  return typeof v==="number"&&Number.isFinite(v)&&v>=0 ? v.toLocaleString("zh-CN",{maximumFractionDigits:digits}) : "—";
}
export function timeText(ms:number){
  const seconds=Math.floor(Math.max(0,ms)/1000);
  return [Math.floor(seconds/60),seconds%60].map(x=>String(x).padStart(2,"0")).join(":");
}
export function safeError(v:unknown) {
  const raw=typeof v==="string"?v:v&&typeof v==="object"&&"message" in v?String(v.message):"操作未完成，请检查配置后重试。";
  return raw.replace(/(?:https?|wss?|rtmps?|rtsp):\/\/[^\s，。；）]+/giu,"[地址已隐藏]")
    .replace(/\b(?:Bearer\s+|sk-|AKID)[\w./+=~-]+/gi,"[已隐藏]")
    .replace(/(["']?(?:secret_?(?:id|key)|api_?key|signature|authorization|sign_?token|checksum)["']?\s*[:=]\s*)[^\s,，；;&]+/gi,"$1[已隐藏]")
    .slice(0,540);
}
export function isValue(x:any):x is number{return typeof x==="number"&&Number.isFinite(x)&&x>=0;}
export function stats(values:unknown[]){
  const a=values.filter(isValue).sort((x,y)=>x-y);
  const n=a.length,at=(p:number)=>a[Math.ceil(n*p)-1];
  return {n,mean:n?a.reduce((sum,x)=>sum+x,0)/n:undefined,p50:at(.5),p95:at(.95)};
}
export type Phase={name:string;ms:number;requestId?:string;connectionId?:string;error?:string;channel?:string};
export interface Round {
  id:string; callId?:string; mode:string; user:string; answer:string; status:Status; group:Dict;
  metrics:Dict; events:Phase[]; channels:Record<string,Dict>; error?:string; seq:number; closed?:boolean;
}
export const metricDefs=[
  ["stop_to_sound","停说到首声","human_end","player_first"],
  ["asr_final","识别定稿","human_end","asr_final"],
  ["model_first","模型首字","model_req","model_first"],
  ["tts_first","合成首包","tts_send","tts_audio"],
  ["mic_start","麦克风启动","mic_open","mic_first"],
  ["call_ready","接通至可用","call_start","call_ready"],
  ["asr_connect","识别建连","asr_connect","asr_upgrade"],
  ["asr_ready","识别就绪","asr_upgrade","asr_ready"],
  ["asr_first","识别首字","asr_audio","asr_first"],
  ["vad_wait","断句等待","human_end","utterance"],
  ["submit","定稿至提交","asr_final","model_req"],
  ["model_headers","模型响应头","model_req","model_headers"],
  ["model_event","模型首事件","model_req","model_event"],
  ["model_done","生成结束","model_req","model_done"],
  ["tts_queue","首字至送合成","model_first","tts_send"],
  ["tts_connect","合成建连","tts_connect","tts_upgrade"],
  ["tts_ready","合成就绪","tts_upgrade","tts_ready"],
  ["local_play","本地送播","tts_audio","player_first"],
  ["ptt_to_sound","松手到首声","released","player_first"],
  ["send_to_first","发送到首字","submit","model_first"],
  ["send_to_sound","发送到首声","submit","player_first"],
  ["translate_connect","翻译建连","translate_connect","translate_upgrade"],
  ["translate_ready","翻译就绪","translate_upgrade","translate_ready"],
  ["translate_first","首译","translate_audio","translate_first"],
  ["translate_final","翻译定稿","human_end","translate_final"],
] as const;
export const phaseNames: Record<string,string>={
  call_start:"点击接通",call_ready:"设备及识别就绪",mic_open:"请求打开麦克风",mic_first:"首个采集帧",
  human_start:"检测到人声", human_end:"末个人声帧", released:"松开按键",submit:"点击发送",
  utterance:"本地断句确认",tts_final:"合成结束",asr_connect:"识别开始建连", asr_upgrade:"识别 HTTP 101",
  asr_ready:"识别业务就绪",asr_audio:"发送首个人声帧",asr_first:"首次有效转写",asr_final:"识别定稿",
  model_req:"发起模型请求",model_headers:"模型响应头",model_event:"首个流事件",model_first:"首个可见正文",
  model_done:"生成结束",tts_connect:"合成开始建连",tts_upgrade:"合成 HTTP 101",tts_ready:"合成业务就绪",
  tts_send:"发送合成文本",tts_audio:"收到音频首包",player_first:"首个输出样本",player_done:"播放完成",
  translate_connect:"翻译开始建连",translate_upgrade:"翻译 HTTP 101",translate_ready:"翻译业务就绪",
  translate_audio:"翻译首个音频帧",translate_first:"首个译文",translate_final:"翻译定稿",
};
export function pair(r:Round|undefined,key:string){
  const def=metricDefs.find(([k])=>key===k);
  const find=(s:string)=>r?.events.find(x=>x.name===s);
  if(!def)return {start:undefined,end:undefined,value:undefined};
  const start=find(def[2])??(def[2]==="human_end"&&key!=="vad_wait"?(find("released")??find("utterance")):undefined),end=find(def[3]);
  const value=r?.metrics[key];
  return {start,end,value:isValue(value)?value:start&&end&&end.ms>=start.ms?end.ms-start.ms:undefined};
}
export const modeLabel=(v:string)=>({text:"键盘",keyboard:"键盘",ptt:"按住说话",call:"语音通话",sample:"本地样本",test:"单测"} as Dict)[v]??v;
export function groupKey(r:Round){
  const g=r.group;
  return JSON.stringify([g.mode??r.mode,g.asr_mode,g.engine,g.model,g.voice_type,g.transport,g.proxy,g.route,g.routes?.asr,g.routes?.model,g.routes?.tts,!!g.reused,g.sample_rate,g.speed,g.group_id]);
}
export function groupLabel(r:Round){
  const g=r.group;
  const label= [modeLabel(g.mode??r.mode),g.engine,g.model,voiceName(g.voice_type),g.route||(g.proxy==="system"?"系统代理":"直连"),g.reused?"已复用":"新连接"];
  return label.filter(Boolean).join(" · ");
}
export function grouped(r:Round,rows:Round[],resetBefore:number) {
  const key=groupKey(r), all=rows.filter(x=>x.seq>resetBefore&&groupKey(x)===key);
  const passed=all.filter(x=>x.status==="passed");
  return {passed,failed:all.filter(x=>x.status==="failed").length,cancelled:all.filter(x=>x.status==="cancelled").length,
    partial:all.filter(x=>x.status==="partial").length,
    stats:(metric:string)=>stats(passed.map(x=>pair(x,metric).value))};
}
export function safeSummary(rows:Round[]){
  const groups = new Map<string,number>();
  const phases = new Set(Object.keys(phaseNames));
  const result=rows.map(r=>{
    const group=groupKey(r); if(!groups.has(group))groups.set(group,groups.size+1);
    const metrics:Dict={};
    for(const [key] of metricDefs){
      const v=pair(r,key).value;
      if(isValue(v)) metrics[key]=v;
    }
    return {
      seq:r.seq,group:groups.get(group),mode:["ptt","text","keyboard","call","sample","test"].includes(r.mode)?r.mode:"other",
      state:Object.hasOwn(statusText,r.status)?r.status:"pending",
      voice_type:/^\d{1,7}$/.test(String(r.group.voice_type))?Number(r.group.voice_type):undefined,
      proxy:r.group.proxy==="system"?"system":r.group.proxy==="direct"?"direct":undefined,
      reused:!!r.group.reused,metrics,
      events:r.events.filter(e=>phases.has(e.name)&&isValue(e.ms)).map(({name,ms})=>({name,ms}))
    };
  });
  return {unit:"ms",note:"输出回调为软件估算；相同组号代表相同配置。",rounds:result};
}
export function estimate(ids:string[],sampleMs:number|null,textById:Record<string,string>,byUrl=false,stream=false){
  const fileCount=ids.filter(x=>sampleServices.includes(x)&&!(x==="file"&&byUrl)).length;
  const voices=ids.filter(isTts);
  const chars=voices.reduce((n,k)=>n+Array.from(textById[k]??defaultText).length,0);
  const audio=sampleMs===null?0:fileCount*sampleMs/1000;
  return {fileCount,chars,audio,voiceCount:voices.length,streamSeconds:ids.includes("async")&&stream?30:0,
    url:ids.includes("file")&&byUrl,model:ids.includes("model"),count:ids.length-(sampleMs===null?fileCount:0)};
}
