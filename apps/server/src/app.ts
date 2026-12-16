import {positionRoutes} from './modules/positions.routes'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import staticPlugin from '@fastify/static'
import rateLimit from '@fastify/rate-limit'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {randomBytes,createHash,randomUUID} from 'node:crypto'
import {ZodError} from 'zod'
import {loadEnv} from './config/env'
import {Store} from './database/db'
import {AppError,ensure} from './errors'
import {systemRoutes} from './modules/system.routes'
import {speechRoutes} from './modules/speech.routes'
import {knowledgeRoutes} from './modules/knowledge.routes'
import {userRoutes} from './modules/users.routes'
import {interviewRoutes} from './modules/interview.routes'
import {reportRoutes} from './modules/reports.routes'
import type {Context} from './modules/interview.service'

declare module 'fastify' {interface FastifyRequest {owner:string}}
export async function buildApp(env=loadEnv(),complete?:Context['complete']){
 const app=Fastify({bodyLimit:131072,genReqId:()=>randomUUID(),requestIdHeader:false,forceCloseConnections:'idle'})
 const store=new Store(env)
 app.addHook('onClose',async()=>store.db.close())
 await app.register(cookie,{secret:env.key.toString('hex')})
 await app.register(websocket,{options:{maxPayload:65536}})
 await app.register(rateLimit,{max:180,timeWindow:'1 minute'})
 app.decorateRequest('owner','')
 app.addHook('onRequest',async (r,reply)=>{
  reply.header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('X-Frame-Options','DENY')
  if(!r.url.startsWith('/api/')&&!r.url.startsWith('/ws/'))return
  reply.header('Cache-Control','no-store')
  const origin=r.headers.origin
  ensure(!origin||(URL.canParse(origin)&&new URL(origin).host===r.headers.host&&['http:','https:'].includes(new URL(origin).protocol)),'请求来源无效',403,'ORIGIN')
  ensure(r.headers['sec-fetch-site']!=='cross-site','不支持跨站请求',403,'ORIGIN')
  if(r.url.startsWith('/api/v1/health')||r.url.startsWith('/api/v1/openapi.json'))return
  const token=r.cookies.il_sid? r.unsignCookie(r.cookies.il_sid).value:null
  const session=token||randomBytes(32).toString('base64url')
  if(!token)reply.setCookie('il_sid',session,{path:'/',httpOnly:true,signed:true,secure:env.secure,sameSite:'strict',maxAge:31536000})
  r.owner=createHash('sha256').update(session).digest('hex')
  store.profile(r.owner)
 })
 app.addHook('preSerialization',async (r,reply,data)=>{
  if(!r.url.startsWith('/api/')||reply.statusCode>=400||r.url.startsWith('/api/v1/openapi.json'))return data
  return {success:true,data,requestId:r.id}
 })
 app.setErrorHandler((e,r,reply)=>{
  const status=e instanceof AppError?e.statusCode:e instanceof ZodError?400:(e as {statusCode?:number}).statusCode||500
  const error=e instanceof AppError?{message:e.message,code:e.code}:{message:status===429?'请求过于频繁，请稍后重试':status>=500?'服务暂时不可用':`请求参数无效${e instanceof ZodError?' · '+e.issues[0].path.join('.'):''}`,code:status===429?'RATE_LIMIT':status>=500?'INTERNAL':'INVALID_REQUEST'}
  if(status>=500&&!(e instanceof AppError))console.error('请求处理失败',r.id,(e as Error).name)
  reply.code(status).send({success:false,error,requestId:r.id})
 })
 positionRoutes(app,store,complete);systemRoutes(app,store);knowledgeRoutes(app,store);userRoutes(app,store);speechRoutes(app,store);interviewRoutes(app,store,complete);reportRoutes(app,store)
 const web=existsSync(join(env.web,'index.html'))
 if(web)await app.register(staticPlugin,{root:env.web,dotfiles:'deny'})
 app.setNotFoundHandler((r,reply)=>{
  if(web&&r.method==='GET'&&!/^\/(?:api|ws)(?:\/|$)/.test(r.url)&&!r.url.split('?')[0].includes('.')&&r.headers.accept?.includes('text/html'))return reply.sendFile('index.html')
  throw new AppError('资源不存在',404,'NOT_FOUND')
 })
 return app
}
