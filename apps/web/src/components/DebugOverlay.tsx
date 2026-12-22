import {useState,useSyncExternalStore} from 'react'
import type {InterviewSessionDto} from '@interviewlab/shared'
import {clear,snapshot,subscribe} from '../lib/debug'
export function DebugOverlay({page,session}:{page:string;session:InterviewSessionDto|null}){
 const [mini,toggle]=useState(false)
 const [left,setLeft]=useState(false)
 const dockLabel=left?'移至右上角':'移至左下角'
 const {metrics,events}=useSyncExternalStore(subscribe,snapshot)
 const c=session?.config
 return <aside className={`debug-overlay${left?' dock-left':''}`} aria-label="调试信息">
  <header><button onClick={()=>toggle(!mini)}>{mini?`调试 · ${metrics['API 往返']??'展开'}`:'性能调试 −'}</button><button type="button" aria-label={dockLabel} title={dockLabel} onClick={()=>setLeft(!left)}>{left?'↗':'↙'}</button>{!mini&&<button onClick={clear}>清空</button>}</header>
  {!mini&&<><div>{c?`${c.mode==='simulation'?'完整模拟':'实时指导'} · ${c.questionMode==='ai'?'生成式':'题库'} · ${c.interaction==='immersive'?'沉浸':'标准'}`:page}</div>
  {Object.entries(metrics).map(([k,v])=><div key={k}>{k} <strong>{v}</strong></div>)}
  <hr/>{events.map((v,i)=><div key={i}>{v}</div>)}</>}
 </aside>
}
