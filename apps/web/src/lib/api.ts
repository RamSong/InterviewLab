import type {ApiResponse,Meta} from '@interviewlab/shared'
import {debugging,trace} from './debug'
let bootstrap:Promise<Meta>|undefined
export function refreshMeta(){
 bootstrap=request<Meta>('/meta',undefined,'GET').catch(e=>{bootstrap=undefined;throw e})
 return bootstrap
}
export async function api<T>(path:string,body?:unknown,method=body===undefined?'GET':'POST',signal?:AbortSignal):Promise<T>{
 const meta=await (bootstrap??refreshMeta())
 if(path==='/meta'&&method==='GET')return meta as T
 return request<T>(path,body,method,signal)
}
async function request<T>(path:string,body:unknown,method:string,signal?:AbortSignal):Promise<T>{
 const start=debugging()?performance.now():0
 let data:T|undefined
 try{
  const response=await fetch('/api/v1'+path,{method,signal,credentials:'same-origin',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})
  if(!response.headers.get('content-type')?.includes('application/json'))throw new Error(`服务暂不可用 (${response.status})`)
  const result:ApiResponse<T>=await response.json()
  if(!result.success)throw new Error(result.error?.message||'请求失败')
  data=result.data;return data
 }finally{if(start)trace(path,Math.round(performance.now()-start),data as Parameters<typeof trace>[2])}
}
