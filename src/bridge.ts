import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Dict, LabEvent } from "./domain.ts";
import { safeError } from "./domain.ts";

export const desktop = isTauri();
export async function dispatch<T=any>(action:string,payload:Dict={}): Promise<T> {
  if(!desktop)throw new Error("请用桌面程序运行。浏览器预览无法访问设备、密钥或云服务。");
  try { return await invoke<T>("dispatch",{action,payload}); }
  catch(err){throw new Error(safeError(err));}
}
export async function connect(handler:(e:LabEvent)=>void) {
  if(!desktop) return;
  const stop=await listen<LabEvent>("lab", event=>handler(event.payload));
  window.addEventListener("pagehide",()=>stop(),{once:true});
}
