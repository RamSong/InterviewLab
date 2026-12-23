import "./style.css";
import { $,$$,icon,ib,task,notify,confirmAction,paintWave } from "./ui.ts";
import { desktop,connect } from "./bridge.ts";
import type { View } from "./domain.ts";
import { Home,homeMarkup } from "./home.ts";
import { Lab,labMarkup } from "./lab.ts";
import { Settings,settingsMarkup } from "./settings.ts";

const sections=[["home","主页"],["tests","测试"],["settings","设置"]] as const;
$("#app").innerHTML=`
  <nav aria-label="主要导航">
    <div class="brand" title="InterviewLab · 语音测试台">${icon("wave",25)}</div>
    ${sections.map(([name,label])=>`<button type="button" data-nav="${name}" aria-controls="${name}" aria-current="${name==="home"?"page":"false"}">${icon(name,21)}<span>${label}</span></button>`).join("")}
  </nav>
  <main>
    <div class="preview-note" ${desktop?"hidden":""}>浏览器仅供界面预览，请用桌面程序操作设备与云服务。</div>
    <div id="home" class="page" aria-label="主页">${homeMarkup()}</div>
    <div id="tests" class="page" aria-label="测试" hidden>${labMarkup()}</div>
    <div id="settings" class="page" aria-label="设置" hidden>${settingsMarkup()}</div>
  </main>
  <div id="toast" role="status" hidden>${icon("info")}<span id="toast-text"></span>${ib("dismiss","关闭提示","x")}</div>
  <dialog id="confirm" aria-labelledby="confirm-title" aria-describedby="confirm-body">
    <form method="dialog">
      <h2 id="confirm-title"></h2>
      <p id="confirm-body"></p>
      <div class="row end-row gap8"><button id="confirm-close" value="no" autofocus>取消</button><button id="confirm-ok" value="yes" class="primary">确认</button></div>
    </form>
  </dialog>`;

const home=new Home(),lab=new Lab(),settings=new Settings();
let page:View="home",switching=false;
async function go(target:View){
  if(target===page||switching)return;
  switching=true;
  try{
    if(home.busy)return notify(home.busy==="call"?"请先挂断，再切换页面。":"请先停止当前操作，或等待本轮结束。");
    if(page==="settings"&&settings.saving)return notify("正在保存，请稍候。");
    if(page==="settings"&&settings.dirty){
      if(!await confirmAction("放弃尚未保存的修改？","离开后会清除本次表单中的修改，包括刚输入的密钥。","放弃修改","继续编辑"))return;
      settings.discard();
    }
    if(page==="tests"&&lab.busy){
      if(lab.busy==="tests"&&!await confirmAction("停止测试并离开？","已发出的请求无法撤回。程序会尝试关闭本次创建的直播流任务。","停止并离开"))return;
      await lab.stop();if(lab.busy)return;
    }
    for(const button of $$("nav button"))button.setAttribute("aria-current",button.dataset.nav===target?"page":"false");
    for(const [id] of sections)$("#"+id).hidden=id!==target;
    page=target;$("#toast").hidden=true;
    if(page==="tests")paintWave($<HTMLCanvasElement>("#local-wave"),[]);
    if(page!=="home"&&desktop)void settings.refreshDevices().catch(e=>notify(e));
  }finally{switching=false;}
}
for(const [pageName] of sections)task(`[data-nav="${pageName}"]`,()=>go(pageName));
task("#dismiss",()=>$("#toast").hidden=true);
settings.onChange=v=>{home.configure(v);lab.configure(v);};
settings.onDevices=d=>lab.setDevices(d);
settings.onTest=async()=>{await go("tests");if(page==="tests")await lab.run(["model"]);};
lab.onDevices=()=>settings.refreshDevices();
lab.onSettings=home.onSettings=()=>void go("settings").catch(e=>notify(e));
lab.onSample=ready=>home.setSample(ready);
home.init();lab.init();settings.init();
async function start(){
  await connect(e=>{
    lab.onEvent(e);home.onEvent(e);
    if(e.type==="error"&&!e.roundId&&!lab.busy&&!home.busy)notify(e.message);
  });
  await settings.load();
}
void start().catch(e=>notify(e,0));
