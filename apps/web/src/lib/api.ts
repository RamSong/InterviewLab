import type {ApiResponse} from '@interviewlab/shared'
let bootstrap:Promise<unknown>|undefined
export async function api<T>(path:string,body?:unknown,method=body===undefined?'GET':'POST'):Promise<T>{
 // Establish the signed anonymous cookie once before concurrent initial requests.
 bootstrap??=request('/meta',undefined,'GET').catch(e=>{bootstrap=undefined;throw e})
 const meta=await bootstrap
 if(path==='/meta' && method==='GET')return meta as T
 return request<T>(path,body,method)
}
async function request<T>(path:string,body:unknown,method:string):Promise<T>{
 const response=await fetch('/api/v1'+path,{method,credentials:'same-origin',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})
 if(!response.headers.get('content-type')?.includes('application/json')) throw new Error(`服务暂不可用 (${response.status})`)
 const result:ApiResponse<T>=await response.json()
 if(!result.success) throw new Error(result.error?.message||'请求失败')
 return result.data
}
