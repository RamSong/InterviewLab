import {DatabaseSync} from 'node:sqlite'
import {readFileSync,mkdirSync,realpathSync} from 'node:fs'
import {dirname, isAbsolute, relative, resolve, sep} from 'node:path'
import {
  InterviewerMapSchema, KnowledgeIndexSchema, PositionBundleSchema, StrategiesBundleSchema,
  ProfileSchema, type Meta, type PositionBundle, type Question, type ReportDto, type UserProfile,
} from '@interviewlab/shared'
import type {Env} from '../config/env'
import {ensure} from '../errors'
import type {State} from '../modules/interview.service'

type LoadedPosition = Omit<PositionBundle, 'questions'> & { questions: Question[] }

export function catalog(dir: string) {
  const root = realpathSync(dir)
  function readJson(file: string): unknown {
    const path = file.replaceAll('\\', '/')
    ensure(!/^(?:\/|[a-z]:)/i.test(path), '知识文件必须使用相对路径 ' + file)
    function inside(target: string) {
      const rel = relative(root, target)
      ensure(rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel), '知识文件路径越界 ' + file)
      return target
    }
    const target = inside(realpathSync(inside(resolve(root, path))))
    return JSON.parse(readFileSync(target, 'utf8'))
  }
  const index = KnowledgeIndexSchema.parse(readJson('index.json'))
  const interviewers = InterviewerMapSchema.parse(readJson(index.interviewersFile))
  const strategies = StrategiesBundleSchema.parse(readJson(index.strategiesFile))
  const byPosition: Record<string, LoadedPosition> = Object.create(null)
  const positions: Meta['positions'] = Object.create(null)
  const ids = new Set<string>()
  const total = (items: { weight: number }[]) => items.reduce((sum, item) => sum + item.weight, 0)
  const registered = new Set(index.positions.map(p => p.id))
  ensure(registered.size === index.positions.length, '清单中岗位 ID 重复')
  for (const entry of index.positions) {
    if (!entry.enabled) continue
    const { position, knowledge, questions } = PositionBundleSchema.parse(readJson(entry.file))
    const { id } = entry
    ensure(position.id === id, '清单与岗位 ID 不一致 ' + entry.file)
    ensure(total(position.competencies) === 100, '岗位权重无效 ' + id)
    const local = new Set(knowledge.map(k => k.id))
    for (const item of [...knowledge, ...questions]) {
      ensure(!ids.has(item.id), '知识或题目 ID 重复 ' + item.id)
      ids.add(item.id)
    }
    const normalized = questions.map(q => {
      ensure(total(q.rubric) === 100, '题目权重无效 ' + q.id)
      ensure(q.knowledgeIds.length && q.knowledgeIds.every(k => local.has(k)), '题目必须引用本岗位知识 ' + q.id)
      ensure(position.competencies.some(c => c.id === q.competencyId), '题目能力映射无效 ' + q.id)
      return { ...q, positionIds: [id], competencyByPosition: { [id]: q.competencyId } }
    })
    positions[id] = position
    byPosition[id] = { position, knowledge, questions: normalized }
  }
  const bundles = Object.values(byPosition)
  ensure(bundles.length, '清单至少需要一个启用岗位')
  for (const [key, person] of Object.entries(interviewers)) {
    ensure(key === person.id, '面试官 ID 不一致 ' + key)
    ensure(!person.positionIds || person.positionIds.every(id => registered.has(id)), '面试官引用了未知岗位 ' + key)
  }
  for (const id of Object.keys(positions)) {
    ensure(Object.values(interviewers).some(p => !p.positionIds?.length || p.positionIds.includes(id)), '岗位缺少可用面试官 ' + id)
  }
  const meta: Meta = { positions, interviewers, ...strategies }
  return { index, meta, byPosition, questions: bundles.flatMap(b => b.questions), knowledge: bundles.flatMap(b => b.knowledge) }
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
