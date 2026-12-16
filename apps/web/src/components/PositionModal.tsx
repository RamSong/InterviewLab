import {useEffect,useRef,useState} from 'react'
import {ArrowLeft,Plus,Sparkles,X} from 'lucide-react'
import {PositionBundleSchema,type PositionBundle,type StoredPositionBundle,type PositionQuestion} from '@interviewlab/shared'
import {api} from '../lib/api'
import {Dropdown} from './Dropdown'

const uid=()=>Math.random().toString(36).slice(2,11)
const phases=[{id:'early',name:'前期 · 基础'},{id:'mid',name:'中期 · 进阶'},{id:'late',name:'后期 · 综合'}] as const
const total=(rows:{weight:number}[])=>rows.reduce((sum,r)=>sum+r.weight,0)
const template=():PositionBundle=>{
 const id='job-'+uid()
 return {position:{id,name:'',shortName:'',description:'',tag:'',coreStack:[],defaultProject:'',competencies:['专业基础','工具与方法','问题分析','项目实践','沟通协作'].map((name,i)=>({id:'c'+(i+1),name,weight:20}))},knowledge:[{id:'k-'+uid(),title:'',domain:'',source:'个人整理',version:'1',keywords:[],summary:'',keyPoints:[]}],questions:[]}
}
function question(b:PositionBundle):PositionQuestion{
 return {id:'q-'+uid(),title:'',type:'技术原理题',phase:'early',stage:'基础摸底',question:'',difficulty:2,competencyId:b.position.competencies[0]?.id??'',knowledgeIds:b.knowledge.slice(0,1).map(k=>k.id),misconceptions:[],rubric:Array.from({length:4},(_,i)=>({id:'r'+(i+1),label:'',weight:25,keywords:[]})),followUps:{shallow:'请举例说明。',deep:'如果约束改变，你怎样验证结论？',wrong:'这个判断依赖哪些前提？'},sampleAnswers:{excellent:'',shallow:'',wrong:''}}
}
function fresh(){const b=template();b.questions.push(question(b));return b}
function sourceBundle(raw:string){
 let obj:unknown
 try{obj=JSON.parse(raw)}catch{throw new Error('JSON 语法错误，请检查双引号、逗号和括号。')}
 const result=PositionBundleSchema.safeParse(obj)
 if(!result.success)throw new Error('请检查字段或类型 · '+result.error.issues[0].path.join('.'))
 if(!result.data.position.competencies.length)throw new Error('请填写岗位能力项')
 return result.data
}
function Visual({bundle,onChange,existing}:{bundle:PositionBundle;onChange:(b:PositionBundle)=>void;existing:boolean}){
 const b=structuredClone(bundle),p=b.position
 function change(fn:()=>void){fn();onChange({...b})}
 function field<T extends object>(obj:T,key:keyof T,label:string,multi=false,disabled=false){
  const value=obj[key], array=Array.isArray(value)
  const props={disabled,value:array?value.join('\n'):String(value??''),onChange:(e:{target:{value:string}})=>change(()=>{
   const v=e.target.value
   Object.assign(obj,{[key]:array?v.split('\n'):typeof value==='number'?Number(v):v})
  })}
  return <label key={`${label}-${String(key)}`} className={multi?'pm-wide':''}>{label}{array?'（每行一项）':''}
   {array||multi?<textarea className="textarea-field" {...props}/>:<input className="input-field" type={typeof value==='number'?'number':'text'} {...props}/>}
  </label>
 }
 return <div className="pm-visual">
  <h3>岗位定义</h3><div className="pm-grid">{field(p,'name','岗位名称')}{field(p,'shortName','简称')}{field(p,'id','岗位 ID',false,existing)}{field(p,'tag','标签')}{field(p,'description','简介',true)}{field(p,'coreStack','技术栈')}{field(p,'defaultProject','示例项目',true)}</div>
  <h3>能力权重 · {total(p.competencies)} / 100</h3>
  {p.competencies.map((c,i)=><div className="pm-grid pm-score" key={i}>{field(c,'id','能力 ID')}{field(c,'name','名称')}{field(c,'weight','权重')}</div>)}
  <h3>知识库 · {b.knowledge.length}</h3>
  {b.knowledge.map((k,i)=><details key={i} open={i===0&&!existing}><summary>{i+1}. {k.title||'新知识'}</summary><div className="pm-grid">
   {field(k,'id','知识 ID')}{field(k,'title','标题')}{field(k,'domain','领域')}{field(k,'version','版本')}{field(k,'source','来源')}{field(k,'keywords','关键词')}{field(k,'summary','摘要',true)}{field(k,'keyPoints','核心要点',true)}
  </div><button className="btn btn-sm" onClick={()=>change(()=>b.knowledge.splice(i,1))}>移除知识</button></details>)}
  <button className="btn" onClick={()=>change(()=>b.knowledge.push(template().knowledge[0]))}>＋ 添加知识</button>
  <h3>分阶段题库 · {b.questions.length}</h3>
  {b.questions.map((q,i)=><details key={i} open={i===0&&!existing}><summary>{i+1}. {q.title||'新题目'} · {phases.find(a=>a.id===q.phase)?.name}</summary>
   <div className="pm-grid">{field(q,'id','题目 ID')}{field(q,'title','标题')}
   <div>面试阶段<Dropdown ariaLabel="面试阶段" options={phases} value={q.phase} onChange={v=>change(()=>q.phase=v)}/></div>
   {field(q,'stage','阶段描述')}{field(q,'difficulty','难度 1–5')}{field(q,'type','题型（如行为面试题）')}
   <div>关联能力<Dropdown ariaLabel="关联能力" options={p.competencies} value={q.competencyId} onChange={v=>change(()=>q.competencyId=v)}/></div>
   <label><input type="checkbox" checked={!!q.isProjectQuestion} onChange={e=>change(()=>q.isProjectQuestion=e.target.checked)}/> 项目深挖题</label>
   {field(q,'question','题干',true)}{field(q,'misconceptions','常见误区')}
   <div>关联知识{b.knowledge.map((k,j)=><label key={j}><input type="checkbox" checked={q.knowledgeIds.includes(k.id)} onChange={e=>change(()=>q.knowledgeIds=e.target.checked?[...q.knowledgeIds,k.id]:q.knowledgeIds.filter(x=>x!==k.id))}/> {k.title||k.id}</label>)}</div></div>
   <h4>评分点 · {total(q.rubric)} / 100</h4>
   {q.rubric.map((r,j)=><div className="pm-grid" key={j}>{field(r,'id','ID')}{field(r,'weight','权重')}{field(r,'label','评分依据')}{field(r,'keywords','关键词')}</div>)}
   <div className="pm-grid">{field(q.followUps,'shallow','回答浅显时追问')}{field(q.followUps,'deep','深入追问')}{field(q.followUps,'wrong','纠偏追问')}{field(q.sampleAnswers,'excellent','优秀回答',true)}{field(q.sampleAnswers,'shallow','浅显回答',true)}{field(q.sampleAnswers,'wrong','错误回答',true)}</div>
   <button className="btn btn-sm" onClick={()=>change(()=>b.questions.splice(i,1))}>移除题目</button>
  </details>)}
  <button className="btn" onClick={()=>change(()=>b.questions.push(question(b)))}>＋ 添加题目</button>
 </div>
}

type Props={close:()=>void;select:(id:string)=>void;refresh:()=>Promise<void>}
export function PositionModal({close,select,refresh}:Props){
 const ref=useRef<HTMLDialogElement>(null)
 const [list,setList]=useState<StoredPositionBundle[]>([]),[edit,setEdit]=useState<PositionBundle>(),[existing,setExisting]=useState('')
 const [raw,setRaw]=useState<string>(),[readonly,setReadonly]=useState(false),[generate,setGenerate]=useState(false)
 const [title,setTitle]=useState(''),[requirements,setRequirements]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[seconds,setSeconds]=useState(0)
 function load(){return api<StoredPositionBundle[]>('/positions').then(setList)}
 useEffect(()=>{const dialog=ref.current!;dialog.showModal();void load().catch(e=>setError(e.message));return ()=>dialog.close()},[])
 useEffect(()=>{if(!busy||!generate)return;const timer=setInterval(()=>setSeconds(n=>n+1),1000);return ()=>clearInterval(timer)},[busy,generate])
 function back(){setEdit(undefined);setRaw(undefined);setGenerate(false);setError('');setReadonly(false);setExisting('')}
 function start(item?:StoredPositionBundle){
  const b=item?{position:item.position,questions:item.questions,knowledge:item.knowledge}:fresh()
  setError('');setExisting(item?.position.id??'');setEdit(b);setReadonly(!!item?.builtin);setRaw(item?.builtin?JSON.stringify(b,null,2):undefined)
 }
 async function run(fn:()=>Promise<void>){setBusy(true);setSeconds(0);setError('');try{await fn()}catch(e){setError(e instanceof Error?e.message:'操作失败')}finally{setBusy(false)}}
 async function save(){
  const bundle=raw===undefined?edit:sourceBundle(raw)
  const result=await api<StoredPositionBundle>(existing?'/positions/'+encodeURIComponent(existing):'/positions',bundle,existing?'PUT':'POST')
  await refresh();select(result.position.id)
 }
 async function create(){
  const {bundle}=await api<{bundle:StoredPositionBundle}>('/positions/generate',{title,requirements})
  await refresh();select(bundle.position.id)
 }
 return <dialog ref={ref} className="position-modal" aria-label="岗位与题库管理" onCancel={e=>{e.preventDefault();if(!busy)close()}} onClick={e=>{if(!busy&&e.target===ref.current)close()}}>
  <div className="pm-body">
   <header>{(edit||generate)&&<button className="icon-btn" disabled={busy} onClick={back} aria-label="返回岗位列表"><ArrowLeft className="icon"/></button>}
    <h2>{generate?'AI 生成岗位与题库':readonly?'标准格式示例':edit?existing?'编辑岗位':'添加新岗位':'岗位与题库管理'}</h2>
    <button className="icon-btn" aria-label="关闭岗位管理" disabled={busy} onClick={close}><X size={19}/></button>
   </header>
   <div className="pm-scroll" key={generate?'generate':edit?'edit':'list'}>
   {generate?<div className="pm-visual"><label>岗位名称<input className="input-field" maxLength={80} value={title} onChange={e=>setTitle(e.target.value)} placeholder="例如 Go 云原生开发工程师"/></label>
    <label>岗位要求 / JD<textarea className="textarea-field" rows={8} maxLength={3000} value={requirements} onChange={e=>setRequirements(e.target.value)} placeholder="描述职责、经验要求、技术栈与面试重点…"/></label>
    <p className="row-detail">将使用当前大语言模型生成并保存岗位、五项能力、知识和三阶段题库。请勿输入保密内容，生成后可编辑核对。</p></div>:
    edit?<>{!readonly&&<div className="segmented"><button className={'seg-btn '+(raw===undefined?'selected':'')} onClick={()=>{if(raw!==undefined)try{setEdit(sourceBundle(raw));setRaw(undefined);setError('')}catch(e){setError(String(e))}}}>可视化编辑</button>
    <button className={'seg-btn '+(raw!==undefined?'selected':'')} onClick={()=>{if(raw===undefined)setRaw(JSON.stringify(edit,null,2))}}>标准 JSON</button></div>}
    <details className="pm-help" open={raw!==undefined}><summary>格式规范与填写说明</summary>
    <p>position 填岗位信息，ID 以字母开头，可含数字、短横线和下划线。competencies 填能力名称、ID 和权重，合计 100。修改 ID 时同步更新引用。</p>
    <p>knowledge 填知识标题、摘要、来源、版本、关键词与要点。questions 中的 knowledgeIds 至少引用一条本岗位知识，competencyId 引用一项能力。知识和题目 ID 请勿与其他岗位重复。</p>
    <p>phase 用 early、mid、late 表示前、中、后期，difficulty 为 1–5。建议至少四道题，包含项目深挖题和行为面试题。rubric 填四个独立评分点、关键词和权重，合计 100。followUps 填浅层、深层和纠偏追问，sampleAnswers 填优秀、浅显和错误范例。</p></details>
    {raw!==undefined?<><textarea className="textarea-field mono pm-source" aria-label="岗位 JSON" spellCheck={false} readOnly={readonly} value={raw} onChange={e=>setRaw(e.target.value)}/>{!readonly&&<button className="btn" onClick={()=>{if(confirm('用空白模板替换当前内容？'))setRaw(JSON.stringify(fresh(),null,2))}}>填入模板</button>}</>:<Visual existing={!!existing} bundle={edit} onChange={setEdit}/>}</>:
    <>{!list.length&&!error&&<p>正在读取岗位…</p>}{list.map(item=><div className="pm-row" key={item.position.id}>
      <button className="btn btn-ghost" onClick={()=>select(item.position.id)}>{item.position.name}</button>
      <span className="row-detail">{item.builtin?'内置':'自定义'} · {item.questions.length} 题</span>
      <button className="btn btn-sm" onClick={()=>start(item)}>{item.builtin?'查看格式示例':'编辑'}</button>
      {!item.builtin&&<button className="btn btn-sm btn-ghost" disabled={busy} onClick={()=>{if(confirm(`删除「${item.position.name}」和所属题库？历史报告仍保留。`))void run(async()=>{await api('/positions/'+encodeURIComponent(item.position.id),undefined,'DELETE');await Promise.all([load(),refresh()])})}}>删除</button>}
      <button className="btn btn-sm" onClick={()=>select(item.position.id)}>选用</button>
    </div>)}<button className="btn pm-add" onClick={()=>start()}><Plus className="icon"/>添加新岗位</button>
    <button className="btn btn-primary pm-add" onClick={()=>{setGenerate(true);setError('')}}><Sparkles className="icon"/>输入岗位要求，一键 AI 生成</button></>}
   </div>
   {error&&<div className="form-error" role="alert">{error}</div>}
   {(edit||generate)&&<footer><button className="btn" disabled={busy} onClick={back}>返回列表</button>
    {readonly?<button className="btn btn-primary" onClick={()=>select(existing)}>选用岗位</button>:<button className="btn btn-primary" disabled={busy||(generate&&(title.trim().length<2||requirements.trim().length<4))} onClick={()=>void run(generate?create:save)}>{busy?generate?`生成中 · ${seconds} 秒`:'保存中…':generate?'生成并选用':'保存并选用'}</button>}
   </footer>}
  </div>
 </dialog>
}
