import {DatabaseSync} from 'node:sqlite'
import {readFileSync,mkdirSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {z} from 'zod'
import {MetaSchema,QuestionSchema,KnowledgeSchema,ProfileSchema,type ReportDto,type UserProfile} from '@interviewlab/shared'
import type {Env} from '../config/env'
import {ensure} from '../errors'
import type {State} from '../modules/interview.service'

function catalog(dir:string){
 const read=(name:string)=>JSON.parse(readFileSync(join(dir,name+'.json'),'utf8'))
 const meta=MetaSchema.parse(read('roles')),questions=z.array(QuestionSchema).parse(read('questions')),knowledge=z.array(KnowledgeSchema).parse(read('knowledge'))
 const total=(items:{weight:number}[])=>items.reduce((n,r)=>n+r.weight,0)
 for(const p of Object.values(meta.positions))ensure(total(p.competencies)===100,'岗位权重无效 '+p.id)
 for(const q of questions){
  ensure(total(q.rubric)===100 && q.knowledgeIds.length && q.knowledgeIds.every(k=>knowledge.some(i=>i.id===k)),'题目权重或关联无效 '+q.id)
  for(const p of q.positionIds)ensure(meta.positions[p]?.competencies.some(c=>c.id===q.competencyByPosition[p]),'题目能力映射无效 '+q.id)
 }
 return {meta,questions,knowledge}
}
export class Store {
 readonly db:DatabaseSync
 readonly assets:ReturnType<typeof catalog>
 constructor(readonly env:Env){
  this.assets=catalog(env.knowledge)
  if(env.db!==':memory:')mkdirSync(dirname(env.db),{recursive:true})
  this.db=new DatabaseSync(env.db)
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
   CREATE TABLE IF NOT EXISTS roles_meta(id TEXT PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS knowledge_items(id TEXT PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,profile TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS user_settings(owner TEXT PRIMARY KEY REFERENCES users(id),cipher TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS interviews(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),version INTEGER NOT NULL,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS interview_turns(interview_id TEXT REFERENCES interviews(id),idx INTEGER,body TEXT NOT NULL,PRIMARY KEY(interview_id,idx));
   CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY REFERENCES interviews(id),owner TEXT NOT NULL REFERENCES users(id),position TEXT NOT NULL,date TEXT NOT NULL,body TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS by_owner ON reports(owner,date DESC); PRAGMA user_version=1;`)
  this.transaction(()=>{
   this.db.exec('DELETE FROM knowledge_items;DELETE FROM questions;DELETE FROM roles_meta')
   this.db.prepare('INSERT INTO roles_meta VALUES(?,?)').run('roles',JSON.stringify(this.assets.meta))
   for(const [table,items] of [['questions',this.assets.questions],['knowledge_items',this.assets.knowledge]] as const){
    const stmt=this.db.prepare(`INSERT INTO ${table} VALUES(?,?)`);for(const item of items)stmt.run(item.id,JSON.stringify(item))
   }
  })
 }
 transaction(fn:()=>void){this.db.exec('BEGIN IMMEDIATE');try{fn();this.db.exec('COMMIT')}catch(e){this.db.exec('ROLLBACK');throw e}}
 profile(owner:string):UserProfile{
  const row=this.db.prepare('SELECT profile FROM users WHERE id=?').get(owner)
  if(row)return ProfileSchema.parse(JSON.parse(String(row.profile)))
  const profile=ProfileSchema.parse({});this.saveProfile(owner,profile);return profile
 }
 saveProfile(owner:string,profile:UserProfile){this.db.prepare('INSERT INTO users VALUES(?,?) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile').run(owner,JSON.stringify(profile))}
 create(owner:string,state:State){this.db.prepare('INSERT INTO interviews VALUES(?,?,?,?)').run(state.id,owner,state.version,JSON.stringify(state))}
 get<T extends State|ReportDto>(table:'interviews'|'reports',owner:string,id:string):T{
  const row=this.db.prepare(`SELECT body FROM ${table} WHERE owner=? AND id=?`).get(owner,id)
  ensure(row,'记录不存在',404,'NOT_FOUND');return JSON.parse(String(row.body))
 }
 save(owner:string,state:State,previous:number,report?:ReportDto){
  this.transaction(()=>{
   const result=this.db.prepare('UPDATE interviews SET version=?,body=? WHERE id=? AND owner=? AND version=?').run(state.version,JSON.stringify(state),state.id,owner,previous)
   ensure(result.changes===1,'面试进度已更新，请刷新页面',409,'STALE_SESSION')
   const insert=this.db.prepare('INSERT OR IGNORE INTO interview_turns VALUES(?,?,?)')
   state.turns.forEach((turn,i)=>insert.run(state.id,i,JSON.stringify(turn)))
   if(report)this.db.prepare('INSERT INTO reports VALUES(?,?,?,?,?)').run(report.id,owner,report.config.positionId,report.date,JSON.stringify(report))
  })
 }
 reports(owner:string,position=''):ReportDto[]{return this.db.prepare("SELECT body FROM reports WHERE owner=? AND (?='' OR position=?) ORDER BY date DESC").all(owner,position,position).map(row=>JSON.parse(String(row.body)))}
}
