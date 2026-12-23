import { defaults, publicSettings, secretKeys, tiers, safeError, configured } from "./domain.ts";
import type { Dict } from "./domain.ts";
import { $, $$, set, esc, visible, options, input, switcher, icon, task, button, ib, notify, confirmAction } from "./ui.ts";
import { desktop, dispatch } from "./bridge.ts";

const attr=(k:string)=>`id="f-${k}" name="${k}" autocomplete="off" spellcheck="false" data-field="${k}"`;
const field=(k:string,label:string,placeholder="",extra="",type="text")=>{
  const secret=secretKeys.includes(k);
  return `<div class="field"><label for="f-${k}">${label}</label>
    <div class="field-edit"><input ${attr(k)} type="${secret?"password":type}" placeholder="${esc(placeholder)}" data-hint="${esc(placeholder)}" ${extra}>
    ${secret?`<button type="button" class="icon-button clear-one" data-clear="${k}" title="清除${label}" aria-label="清除${label}">${icon("x",14)}</button>`:""}</div></div>`;
};
const number=(k:string,label:string,min:number,max:number,step=1)=>field(k,label,"",`min="${min}" max="${max}" step="${step}" required`,"number");
const pick=(k:string,label:string,pairs:readonly (readonly (string|number)[])[],attrs="")=>`<div class="field"><label for="f-${k}">${label}</label><select ${attr(k)} ${attrs}>${options(pairs)}</select></div>`;
const flag=(k:string,label:string)=>switcher("f-"+k,label,`data-field="${k}"`);
const creds=(key="")=>`<div class="form-grid three">
  ${field(key+"app_id","AppID","标准 API 可留空",'inputmode="numeric" pattern="[0-9]*" maxlength="24"')}
  ${field(key+"secret_id","SecretId","输入凭据 ID")}
  ${field(key+"secret_key","SecretKey","输入密钥")}
</div>`;
const more=(title:string,body:string)=>`<details class="more"><summary>${icon("right",14)}${title}</summary><div class="more-content">${body}</div></details>`;
export const settingsMarkup=()=>`
  <header class="page-header"><h1>设置</h1><div class="toolbar">
    <span id="saved-info" class="muted" role="status"></span>
    ${button("import-settings","导入本机配置","upload","subtle")}
    ${button("save-settings","保存设置","check","primary")}
  </div></header>
  <div class="page-scroll"><form id="settings-form" autocomplete="off" class="page-inner settings-body" novalidate>
    <section><div class="section-header"><h2>腾讯云</h2><span class="secondary" id="cloud-ready"></span></div>
      <p>识别、翻译和合成共用一套凭据。建议使用仅授予必要权限的 CAM 子账号。</p>
      ${creds()}
      <div class="row gap8 wrap">${button("find-app","查询本账号 AppID","plug","small")}<span id="find-result" class="secondary" role="status">使用已保存的全局密钥查询腾讯云 CAM，仅填入 AppID。</span></div>
      ${more("按服务覆盖凭据",`<p>开启后只用该组账号，不从全局补齐缺失字段。实时识别、翻译、极速版和流式合成需 AppID。</p>
      ${[["asr","语音识别"],["translate","实时翻译"],["tts","语音合成"]].map(([k,v])=>`<div class="override">${flag(k+"_override",v+"独立配置")}<div id="override-${k}" hidden>${creds(k+"_")}</div></div>`).join("")}`)}
    </section>
    <section><div class="section-header"><h2>文本模型</h2><span id="model-ready" class="secondary"></span></div>
      <p>OpenAI 兼容 · Chat Completions。使用 API 根路径，保留网关前缀，不自动追加 /v1。</p>
      <div class="form-grid three">
        ${field("base_url","Base URL","https://example.com/v1")}
        ${field("api_key","API Key","无鉴权网关可留空")}
        ${field("model","模型 ID","手动填写或拉取列表",'list="available-models" maxlength="300"')}
      </div>
      <datalist id="available-models"></datalist>
      <p id="http-warning" class="notice" hidden>${icon("warn")}明文 HTTP 不加密，对话与模型凭据可能被读取。只在可信本机或受控网络中使用。</p>
      <div class="row gap8 wrap">
        ${button("list-models","拉取列表","down","small")}
        ${button("try-model","测试当前模型","play","small")}
        <span class="secondary" id="model-result" role="status">使用已保存设置。测试将发送 1 条短消息，可能计费。</span>
      </div>
      ${more("模型请求参数",`<div class="form-grid">
        <div class="field wide"><label for="f-system_prompt">系统提示词（可选）</label><div class="field-edit"><textarea rows="2" ${attr("system_prompt")} data-hint="不填则省略 system 消息" placeholder="不填则省略 system 消息"></textarea><button type="button" data-clear="system_prompt" aria-label="清除系统提示词" class="icon-button clear-one">${icon("x",14)}</button></div></div>
        ${number("timeout_s","超时（秒）",1,600)}
        ${pick("reasoning_effort","推理强度",[["","按模型默认 · 不发送"],["none","none"],["minimal","minimal"],["low","low"],["medium","medium"],["high","high"],["xhigh","xhigh"]])}
        ${number("max_tokens","输出上限（0 表示不发送）",0,1000000)}
        ${pick("token_field","输出上限字段",[["max_tokens","max_tokens"],["max_completion_tokens","max_completion_tokens"]])}
      </div>`)}
    </section>
    <section><div class="section-header"><h2>语音</h2>${ib("settings-devices","刷新设备","reset")}</div>
      <div class="form-grid">
        ${pick("input_device","麦克风",[["","系统默认"]])}
        ${pick("output_device","扬声器",[["","系统默认"]])}
        ${pick("asr_mode","语音识别方式",[["realtime","实时识别"],["sentence","松开后一句话识别"]])}
        ${pick("engine","识别引擎（通用）",[["16k_zh","16k_zh · 中文"],["16k_en","16k_en · 英文"]])}
        ${number("silence_ms","断句静音时间（ms）",250,2500,10)}
        ${pick("voice_type","音色档位 · VoiceType",tiers.map(([id,name,tier])=>[id,tier+" · "+name+" "+id]))}
        ${number("speed","语速（0 为默认）",-2,6,.1)}
        ${number("volume","音量（0 为默认）",-10,10,.1)}
        ${pick("sample_rate","合成采样率",[[8000,"8 kHz"],[16000,"16 kHz"],[24000,"24 kHz"]])}
        <div class="field end">${flag("auto_read","自动朗读回复")}</div>
      </div>
      <p id="tier-warning" class="notice" hidden>${icon("warn")}云晓芙属于超自然 2.0，请先确认资源包版本，不与超自然档混用。</p>
      <p>通话使用当前识别方式和流式合成。按住说话与键盘模式可关闭自动朗读。切换音色可能更换计费档位。</p>
      <div class="row gap12 wrap">${flag("auto_interrupt","检测到人声自动打断")}<span class="secondary">仅限耳机环境。播报时只在本机检测人声，不上传。外放请用「打断并说话」。</span></div>
      ${more("热词、替换词与翻译",`<div class="form-grid">
        ${field("hotword_id","实时识别热词表 ID","留空使用服务默认")}
        ${field("replace_text_id","替换词表 ID","留空不指定")}
        ${field("source","源语言","zh",'maxlength="15"')}
        ${field("target","目标语言","en",'maxlength="15"')}
        ${pick("trans_model","翻译模型",[["hunyuan-translation-lite","hunyuan-translation-lite"],["hunyuan-translation","hunyuan-translation"]])}
      </div><p>由腾讯云直译，不经过聊天模型，不额外合成译文。</p>`)}
      ${more("语音流异步识别",`<p>仅使用腾讯云可拉取的直播流与公网回调地址。未填写地址时只能验证任务列表权限。短测默认 30 秒后请求关闭。</p><div class="form-grid three">
        ${field("stream_url","直播流地址","RTMP / RTSP / HTTP，非 HLS")}
        ${field("callback_url","公网回调地址","HTTPS 接收端")}
        ${field("sign_token","SignToken","校验回调原始正文")}
      </div>`)}
    </section>
    <section><h2>网络</h2><p>切换只影响新请求。系统代理按目标地址解析并遵循绕过规则，失败时不会改用直连。</p>
      <div class="radio-row" id="network">
        <label><input type="radio" name="network" value="direct" checked>直连（默认）</label>
        <label><input type="radio" name="network" value="system">使用 Windows 系统代理</label>
      </div>
    </section>
    <section><div class="section-header"><h2>凭据保护</h2>${icon("lock",18)}</div>
      <p>密钥、网关地址、提示词及直播流参数默认仅本次使用。记住后由当前 Windows 用户的 DPAPI 加密保存。掩码表示已填写，留空不变，点 × 标记清除后保存。</p>
      <div class="row between gap12 wrap">${flag("remember","记住本机凭据")}${button("clear-settings","清除全部设置","","small")}</div>
    </section>
  </form></div>`;

type Device={id:string;name:string;isDefault:boolean;rate:number;channels:number;format:string;error?:string};
export type Devices={inputs:Device[];outputs:Device[]};
export function deviceOptions(el:HTMLSelectElement,list:Device[],sel:string){
  const defaultName=list.find(x=>x.isDefault)?.name;
  const pairs=[["","系统默认"+(defaultName?" · "+defaultName:"")],...list.map(x=>[x.id,x.name+(x.isDefault?"（默认）":"")])];
  if(sel&&!list.some(x=>x.id===sel))pairs.push([sel,"已选设备不可用"]);
  el.innerHTML=options(pairs,sel);
}
export class Settings {
  value:Dict=publicSettings(defaults);
  dirty=false;
  saving=false;
  devices:Devices={inputs:[],outputs:[]};
  cleared=new Set<string>();
  onChange:(v:Dict)=>void=()=>{};
  onDevices:(devices:Devices)=>void=()=>{};
  onTest:()=>unknown=()=>{};
  private form=$<HTMLFormElement>("#settings-form");
  init(){
    this.form.addEventListener("submit",e=>{e.preventDefault();void this.save().catch(notify);});
    this.form.addEventListener("input",e=>{
      const key=(e.target as HTMLInputElement).dataset.field;
      if(key&&input("f-"+key).value)this.cleared.delete(key);
      this.mark();this.syncFlags();
    });
    for(const b of $$<HTMLButtonElement>("[data-clear]")){
      b.addEventListener("click",()=>{
        const k=b.dataset.clear!;
        const f=input("f-"+k);f.value="";f.placeholder="保存后清除";
        this.cleared.add(k);this.mark();this.syncFlags();f.focus();
      });
    }
    input("f-auto_interrupt").addEventListener("change",async e=>{
      const f=e.target as HTMLInputElement;
      if(f.checked&&!await confirmAction("确认监听环境","自动打断在播报时也需要检测本机人声。外放可能将播报误识别为你的声音。","我正在戴耳机"))f.checked=false;
    });
    task("#find-app",async()=>{
      if(this.dirty)return notify("请先保存全局密钥，再查询 AppID。");
      if(!this.value.has_secret_id||!this.value.has_secret_key)return notify("请先填写或导入全局 SecretId 和 SecretKey。");
      if(!await confirmAction("查询本账号 AppID？","将使用当前已配置的全局密钥访问腾讯云 CAM，只将 AppID 填入表单，不读取或保存 UIN。保存设置后生效。","查询"))return;
      input("find-app").disabled=true;set("#find-result","正在查询…");
      try{
        const v=await dispatch("app_id_lookup");
        if(!/^\d+$/.test(v.app_id))throw new Error("未返回有效 AppID，请手动填写。");
        input("f-app_id").value=v.app_id;this.mark();set("#find-result","已填入 AppID，保存设置后生效。");
      }catch(e){set("#find-result",safeError(e));}finally{input("find-app").disabled=false;}
    });
    task("#save-settings",()=>this.save());
    task("#settings-devices",()=>this.refreshDevices());
    task("#import-settings",async()=>{
      if(!await confirmAction("从本机导入？","仅由桌面程序读取工作目录中的「模型和腾讯云.txt」。将替换匹配字段，未保存的表单修改会丢失。不发起网络请求。","导入"))return;
      await dispatch("settings_import_local");
      await this.load();
      notify("已导入本机配置，请检查配置状态和凭据保存方式。");
    });
    task("#clear-settings",async()=>{
      if(!await confirmAction("清除全部设置？","删除应用保存的凭据与偏好，不修改你原来的配置文件。","确认清除"))return;
      await dispatch("settings_clear",{scope:"all"}); await this.load();
      set("#model-result","已清除。");$("#available-models").replaceChildren();notify("应用设置已清除。");
    });
    task("#list-models",async()=>{
      if(this.dirty)return notify("请先保存当前设置，再拉取模型列表。");
      if(!this.value.has_base_url)return notify("请先填写 Base URL。");
      set("#model-result","正在获取可用模型…");
      try{
        const data=await dispatch("model_list");
        const ids=(Array.isArray(data)?data:data.models??[]).map((x:any)=>typeof x==="string"?x:x.id).filter(Boolean);
        $("#available-models").innerHTML=options(ids.map((id:string)=>[id,id]));
        set("#model-result",ids.length?`已获取 ${ids.length} 个模型，请在模型 ID 中选择。`:"列表为空，仍可手动填写模型 ID。");
        input("f-model").focus();
      }catch(e){set("#model-result",safeError(e)+"。仍可手填模型 ID。");}
    });
    task("#try-model",async()=>{
      if(this.dirty)return notify("请先保存当前配置，再测试。");
      if(!configured("model",this.value))return notify("请先填写 Base URL 和模型 ID。");
      await this.onTest();
    });
    this.render();
  }
  mark(){this.dirty=true;set("#saved-info","未保存");}
  async load(){
    if(desktop)this.value=publicSettings(await dispatch("settings_get"));
    this.render();this.onChange(this.value);
  }
  async refreshDevices(){
    this.devices=await dispatch<Devices>("devices");
    this.updateDevices(true);this.onDevices(this.devices);
  }
  private updateDevices(preserve=false){
    for(const [key,list] of [["input_device",this.devices.inputs],["output_device",this.devices.outputs]] as const){
      const el=$<HTMLSelectElement>("#f-"+key);
      deviceOptions(el,list,(preserve?el.value:this.value[key])||"");
    }
  }
  private render(){
    this.cleared.clear();
    for(const f of $$<HTMLInputElement>("[data-field]",this.form)){
      const k=f.dataset.field!;
      if(secretKeys.includes(k)){f.value="";f.placeholder=this.value["has_"+k]?"••••••••（已配置）":f.dataset.hint??"";}
      else if(f.type==="checkbox")f.checked=!!this.value[k];
      else f.value=String(this.value[k]??"");
    }
    for(const f of $$<HTMLInputElement>("#network input"))f.checked=f.value===this.value.proxy;
    this.updateDevices();
    this.syncFlags();
    this.dirty=false;set("#saved-info",this.value.remember?"凭据已加密记住":"凭据仅本次");
    set("#cloud-ready",this.value.has_secret_id&&this.value.has_secret_key?(this.value.app_id?"全局凭据已配置":"标准 API 已配置 · 尚缺 AppID"):"全局凭据未配置");
    set("#model-ready",configured("model",this.value)?"已配置":"未配置");
  }
  private syncFlags(){
    for(const name of ["asr","translate","tts"])visible("#override-"+name,input("f-"+name+"_override").checked);
    const entered=input("f-base_url").value.trim();
    visible("#http-warning",entered?/^http:\/\//i.test(entered):this.value.insecure_url&&!this.cleared.has("base_url"));
    const voice=input("f-voice_type").value;
    visible("#tier-warning",voice==="402000");
    const rate=$<HTMLSelectElement>("#f-sample_rate");
    rate.options[2].disabled=voice==="101001";
    if(voice==="101001"&&rate.value==="24000")rate.value="16000";
  }
  async save(){
    if(this.saving)return;
    const payload:Dict={};
    for(const f of $$<HTMLInputElement>("[data-field]",this.form)){
      const k=f.dataset.field!;
      if(!f.validity.valid){
        for(let p:HTMLElement|null=f;p;p=p.parentElement)if(p instanceof HTMLDetailsElement)p.open=true;
        f.reportValidity();return;
      }
      if(secretKeys.includes(k)){
        if(this.cleared.has(k))payload[k]="";
        else if(f.value)payload[k]=k==="system_prompt"?f.value:f.value.trim();
      }else if(f.type==="checkbox")payload[k]=f.checked;
      else if(f.type==="number"||["voice_type","sample_rate"].includes(k))payload[k]=Number(f.value);
      else payload[k]=f.value.trim();
    }
    payload.proxy=$<HTMLInputElement>("#network input:checked").value;
    const has=(k:string)=>Object.hasOwn(payload,k)?!!payload[k]:!!this.value["has_"+k];
    for(const pre of ["","asr_","translate_","tts_"]){
      if(pre&&!payload[pre+"override"])continue;
      const a=has(pre+"secret_id"),b=has(pre+"secret_key");
      if(a!==b||(pre&&!a))return notify("同一组 SecretId 和 SecretKey 需要一起填写或一起清除。");
    }
    if(payload.base_url&&this.value.has_api_key&&!Object.hasOwn(payload,"api_key")){
      if(!await confirmAction("新地址沿用原模型密钥？","后续模型请求会将原 API Key 发送到你刚填写的新网关。如需更换，请先替换或清除原密钥。","确认沿用"))return;
    }
    this.saving=true;input("save-settings").disabled=true;
    try{
      await dispatch("settings_save",payload);
      for(const k of secretKeys)input("f-"+k).value="";
      await this.load();notify(this.value.remember?"设置已保存，凭据已加密。":"设置已保存，凭据只在本次运行中有效。");
    }finally{this.saving=false;input("save-settings").disabled=false;}
  }
  discard(){this.render();}
}
