import {z} from 'zod'
import {RetrievalSchema,type Citation} from '@interviewlab/shared'
import type {FastifyInstance} from 'fastify'
import type {Store} from '../database/db'
const filter=z.object({positionId:z.string().optional(),type:z.string().optional(),q:z.string().max(256).default('')})
const includes=(text:string,query:string)=>text.toLowerCase().includes(query.toLowerCase())
function forPosition(assets:Store['assets'],position?:string){
 if (position === undefined) return { questions: assets.questions, knowledge: assets.knowledge }
 return assets.byPosition[position] ?? { questions: [], knowledge: [] }
}
export function retrieve(assets:Store['assets'],query:string,preferred:string[],position?:string,limit=3):Citation[]{
 return forPosition(assets,position).knowledge.map(item=>{
  const matchedKeywords=item.keywords.filter(k=>includes(query,k))
  const lexical=Math.min(1,matchedKeywords.length/Math.min(4,item.keywords.length||1))
  const score=(preferred.includes(item.id)?0.42:0)+0.43*lexical+(includes(query,item.domain)?0.05:0)+(query.trim()&&includes(item.title,query.trim())?0.1:0)
  return {...item,score:Math.round(score*1000)/1000,matchedKeywords}
 }).filter(i=>i.score>0).sort((a,b)=>b.score-a.score).slice(0,limit)
}
export function knowledgeRoutes(app:FastifyInstance,store:Store){
 app.get('/api/v1/meta',async r=>store.assetsFor(r.owner).meta)
 app.get('/api/v1/questions',async r=>{const {positionId,type,q}=filter.parse(r.query);return forPosition(store.assetsFor(r.owner),positionId).questions.filter(i=>(!type||i.type===type)&&includes(i.title+i.question,q))})
 app.get('/api/v1/knowledge',async r=>{const {positionId,q}=filter.parse(r.query);return forPosition(store.assetsFor(r.owner),positionId).knowledge.filter(i=>includes([i.title,i.summary,...i.keywords].join(' '),q))})
 app.post('/api/v1/retrieve',async r=>{const f=RetrievalSchema.parse(r.body);return retrieve(store.assetsFor(r.owner),f.query,f.preferredIds,f.positionId,f.limit)})
}
