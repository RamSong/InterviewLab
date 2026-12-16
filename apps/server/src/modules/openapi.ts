import {z} from 'zod'
import {PositionBundleSchema,GeneratePositionSchema,RuntimeSettingsSchema,AsrSchema,TtsSchema,CreateInterviewSchema,SubmitAnswerSchema,RevisionSchema,ProfileSchema,RetrievalSchema,QuestionSchema,KnowledgeSchema,MetaSchema} from '@interviewlab/shared'
const preview={settings:RuntimeSettingsSchema.optional()}
const probe=z.object({...preview,message:z.string().min(1).max(500).optional(),target:z.enum(['asr','tts','tencent']).optional()})
const routes:[string,string,string,z.ZodType?,z.ZodType?,string[]?][]=[
 ['get','positions','岗位与题库'],['post','positions','新建岗位',PositionBundleSchema],['put','positions/{id}','修改岗位',PositionBundleSchema],['delete','positions/{id}','删除岗位'],['post','positions/generate','生成岗位',GeneratePositionSchema],['post','decision/probe','检测决策模型'],
 ['get','health','健康检查',undefined,z.object({status:z.literal('ok')})],['get','meta','岗位与面试角色',undefined,MetaSchema],['get','questions','题库与参考回答',undefined,z.array(QuestionSchema),['positionId','q','type']],['get','knowledge','知识来源',undefined,z.array(KnowledgeSchema),['positionId','q']],['post','retrieve','检索引用',RetrievalSchema],
 ['get','profile','读取档案',undefined,ProfileSchema],['put','profile','更新档案',ProfileSchema,ProfileSchema],['get','dashboard','全岗位统计与最近记录'],['get','progress','能力趋势',undefined,undefined,['positionId']],
 ['get','settings','配置与密钥掩码'],['put','settings','保存个人配置',RuntimeSettingsSchema],['post','settings/reset','清除个人配置'],['post','settings/test-llm','测试对话',probe],['post','settings/llm-models','可用模型',probe],['post','settings/query-appid','查询 AppID',probe],
 ['post','speech/asr','一句话识别',AsrSchema.extend(preview)],['post','speech/tts','分段语音合成',TtsSchema.extend(preview)],
 ['post','interviews','创建面试',CreateInterviewSchema],['get','interviews/{id}','恢复面试'],['post','interviews/{id}/answer','提交或修订',SubmitAnswerSchema],['post','interviews/{id}/confirm-round','确认本轮',RevisionSchema],['post','interviews/{id}/finish','结束并归档',RevisionSchema],
 ['get','reports','查询历史',undefined,undefined,['positionId','q','mode']],['get','reports/{id}','详细报告']
]
function json(schema:unknown){return {'application/json':{schema}}}
export function openApi(){
 const paths:Record<string,Record<string,unknown>>={}
 for(const [method,path,summary,input,output,query=[]] of routes){
  const key='/api/v1/'+path;paths[key]??={}
  paths[key][method]={summary,parameters:[...(path.includes('{id}')?[{in:'path',name:'id',required:true,schema:{type:'string'}}]:[]),...query.map(name=>({in:'query',name,schema:{type:'string'}}))],
   ...(input?{requestBody:{required:input!==probe,content:json(z.toJSONSchema(input,{io:'input'}))}}:{}),
   responses:{200:{description:summary,content:json({type:'object',required:['success','data','requestId'],properties:{success:{const:true},requestId:{type:'string'},data:output?z.toJSONSchema(output):{}}})},default:{description:'请求错误。详见 docs/API.md',content:json({type:'object',properties:{success:{const:false},error:{type:'object',properties:{code:{type:'string'},message:{type:'string'}}},requestId:{type:'string'}}})}}}
 }
 return {openapi:'3.1.0',info:{title:'InterviewLab',version:'1.0.0',description:'首次业务请求设置 il_sid。后续请求使用同一浏览器会话。'},paths}
}
