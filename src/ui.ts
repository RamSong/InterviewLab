import { safeError, statusText } from "./domain.ts";
import type { Status } from "./domain.ts";

const paths:Record<string,string>={
  wave:"M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4",
  home:"M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z",
  tests:"M2 12h5l3-8 4 16 3-8h5",
  settings:"M4 7h3m5 0h8M4 17h8m5 0h3M7 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0m5 10a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
  mic:"M9 5a3 3 0 1 1 6 0v7a3 3 0 0 1-6 0ZM5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-3 0h6",
  mute:"m3 3 18 18M9 5a3 3 0 1 1 6 0v6M9 9v3a3 3 0 0 0 5 2M5 10v2a7 7 0 0 0 11 6m3-6v-2M12 19v3",
  speaker:"M3 9h4l5-5v16l-5-5H3ZM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
  new:"M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7m5 1 3 3m1-1-10 10-4 1 1-4L18 3a2.12 2.12 0 1 1 3 3Z",
  send:"M12 20V4m-7 7 7-7 7 7",
  phone:"M4 3h4l2 5-3 2a14 14 0 0 0 7 7l2-3 5 2v4a2 2 0 0 1-2 2C10 21 3 14 2 5a2 2 0 0 1 2-2Z",
  hangup:"M2 14c2-7 18-7 20 0v3l-6-1v-3a10 10 0 0 0-8 0v3l-6 1Z",
  stop:"M6 6h12v12H6Z",play:"M7 4v16l12-8Z",pause:"M8 5v14m8-14v14",
  down:"m6 9 6 6 6-6",right:"m9 6 6 6-6 6",up:"m6 15 6-6 6 6",
  copy:"M9 9h12v12H9ZM5 15H3V3h12v2",download:"M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  upload:"M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5",reset:"M4 11a8 8 0 1 1 2 7M4 5v6h6",
  x:"M6 6l12 12M6 18 18 6",plus:"M12 5v14M5 12h14",check:"m4 12 5 5L20 6",
  warn:"M12 3 2 20h20ZM12 9v4m0 3v.2",circle:"M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  dot:"M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",clock:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  info:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.3",
  shield:"M12 3 4 6v6q0 6 8 10 8-4 8-10V6ZM8 12l3 3 5-6",
  chevrons:"m7 8 5-5 5 5M7 16l5 5 5-5",external:"M13 4h7v7m-9 2 9-9M8 5H4v15h15v-5",
  cmp:"M5 4v16M19 4v16M9 7h10M5 17h10m-3-3 3 3-3 3M12 4 9 7l3 3",
  text:"M4 7V4h16v3M12 4v16m-4 0h8",file:"M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6m-6 4h6",
  lock:"M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3m-4 5v2",
  plug:"M8 3v5m8-5v5M5 8h14v4a7 7 0 0 1-14 0ZM12 19v3",
};
export const icon=(k:string,size=17)=>`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]??paths.circle}"/></svg>`;
export const esc=(v:unknown)=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]);
export const $=<T extends HTMLElement=HTMLElement>(selector:string,root:ParentNode=document):T=>{
  const el=root.querySelector<T>(selector); if(!el)throw new Error("控件未载入："+selector);return el;
};
export const $$=<T extends HTMLElement=HTMLElement>(selector:string,root:ParentNode=document):T[]=>Array.from(root.querySelectorAll<T>(selector));
export const input=(id:string)=>$<HTMLInputElement>("#"+id);
export const set=(id:string,v:unknown)=>{const el=$(id);const str=String(v??"");if(el.textContent!==str)el.textContent=str;};
export const visible=(id:string,bool:boolean)=>{$(id).hidden=!bool;};
export const options=(pairs:readonly (readonly (number|string)[])[],selected?:unknown)=>pairs.map(([k,v])=>`<option value="${esc(k)}"${String(k)===String(selected)?" selected":""}>${esc(v)}</option>`).join("");
export const button=(id:string,label:string,k="",cls="",extra="")=>`<button id="${id}" type="button" class="${cls}" ${extra}>${k?icon(k):""}${esc(label)}</button>`;
export const ib=(id:string,label:string,k:string,cls="")=>`<button id="${id}" type="button" class="icon-button ${cls}" title="${esc(label)}" aria-label="${esc(label)}">${icon(k,18)}</button>`;
export const switcher=(id:string,text:string,attrs="")=>`<label class="switch"><input type="checkbox" id="${id}" role="switch" ${attrs}><span></span>${esc(text)}</label>`;
export const statusIcon=(s:Status)=>({passed:"check",failed:"warn",running:"wave",pending:"circle",partial:"info",cancelled:"x",skipped:"right",unconfigured:"plug"})[s];
export const statusHtml=(s:Status)=>`<span class="state ${s}">${icon(statusIcon(s),15)}${statusText[s]}</span>`;
let toastTimer=0;
export function notify(value:unknown,time=4800){
  const box=$("#toast");
  set("#toast-text",safeError(value));
  box.hidden=false;
  window.clearTimeout(toastTimer);
  if(time>0)toastTimer=window.setTimeout(()=>box.hidden=true,time);
}
export function task(id:string,run:()=>unknown){
  $(id).addEventListener("click",()=>{try{void Promise.resolve(run()).catch(e=>notify(e));}catch(e){notify(e);}});
}
export function confirmAction(title:string,detail:string,ok="确认",decline="取消"):Promise<boolean>{
  const dlg=$<HTMLDialogElement>("#confirm");
  if(dlg.open)return Promise.resolve(false);
  set("#confirm-title",title);set("#confirm-body",detail);set("#confirm-ok",ok);set("#confirm-close",decline);
  dlg.returnValue="";
  dlg.showModal();
  return new Promise(resolve=>dlg.addEventListener("close",()=>resolve(dlg.returnValue==="yes"),{once:true}));
}
export function paintWave(canvas:HTMLCanvasElement,wave:number[],mirror=false){
  if(!canvas.clientWidth||!canvas.clientHeight)return;
  const ratio=Math.min(window.devicePixelRatio||1,2);
  const w=Math.max(1,Math.round(canvas.clientWidth*ratio)),h=Math.max(1,Math.round(canvas.clientHeight*ratio));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  const ctx=canvas.getContext("2d");if(!ctx)return;
  ctx.clearRect(0,0,w,h);
  ctx.strokeStyle="#d7d7d7";ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(0,h/2);ctx.lineTo(w,h/2);ctx.stroke();
  if(!wave||wave.length<2)return;
  ctx.strokeStyle="#171717";ctx.lineWidth=1.6*ratio;ctx.lineCap="round";ctx.lineJoin="round";ctx.beginPath();
  const step=w/Math.max(1,wave.length-1);
  for(let i=0;i<wave.length;i++){
    const x=i*step,val=Math.min(1,Math.max(-1,Number(wave[i])||0));
    const y=val*.45*h;
    if(mirror){ctx.moveTo(x,h/2-y);ctx.lineTo(x,h/2+y);}
    else if(!i)ctx.moveTo(x,h/2-y);else ctx.lineTo(x,h/2-y);
  }
  ctx.stroke();
}
