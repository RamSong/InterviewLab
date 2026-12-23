import {z} from 'zod'
export type ApiResponse<T> = {success:true;data:T;requestId:string}|{success:false;error:{code:string;message:string};requestId:string}
const str=z.string().trim(), id=str.min(1).max(100), field=str.max(256).default(''), key=str.max(2048).default(''), flag=z.boolean().default(false), on=z.boolean().default(true)
const credentials={appId:str.regex(/^\d{0,20}$/).default(''),secretId:key,secretKey:key}
const speech={...credentials,enabled:on,useIndependentCreds:flag}
export const MASK='••••••••'
export const ProviderKindSchema = z.enum(['llm','decision','asr','tts'])
export type ProviderKind = z.infer<typeof ProviderKindSchema>
const decisionProvider = z.enum(['aliyun','ant','custom'])
const auth = z.enum(['raw','bearer'])
const profile = {id:id.optional(), name:str.min(1).max(60), apiKey:key}
const model = str.min(1).max(256), baseUrl = str.min(1).max(1024)
const speechProfile = {...profile,...credentials,provider:z.enum(['tencent','aliyun','local']),region:str.regex(/^[a-z0-9-]{1,40}$/).default('ap-beijing'),workspaceId:str.regex(/^[a-zA-Z0-9-]{0,63}$/).default(''),baseUrl:str.max(1024).default(''),model:field}
export const LlmProfileInputSchema=z.object({...profile,kind:z.literal('llm'),vendor:z.enum(['huawei','aliyun','openai','local','custom']).default('openai'),baseUrl,model,api:z.enum(['chat','responses']).default('chat')})
export const DecisionProfileInputSchema=z.object({...profile,kind:z.literal('decision'),provider:decisionProvider.default('ant'),baseUrl,model,auth:auth.default('bearer'),timeoutMs:z.int().min(500).max(15000).default(4000)})
export const AsrProfileInputSchema=z.object({...speechProfile,kind:z.literal('asr'),wsUrl:str.max(1024).default(''),transport:z.enum(['realtime','sentence']).default('realtime'),engineType:z.enum(['16k_zh','16k_en','16k_zh_large']).default('16k_zh')})
export const TtsProfileInputSchema=z.object({...speechProfile,kind:z.literal('tts'),voice:field,voiceType:z.int().positive().max(2147483647).default(501006),sampleRate:z.literal([8000,16000,22050,24000]).default(24000),codec:z.enum(['wav','mp3']).default('mp3')})
export const ProviderProfileInputSchema=z.discriminatedUnion('kind',[LlmProfileInputSchema,DecisionProfileInputSchema,AsrProfileInputSchema,TtsProfileInputSchema])
export const ActivateProviderSchema=z.object({kind:ProviderKindSchema,id})
export type ProviderProfileInput=z.infer<typeof ProviderProfileInputSchema>
export type ProviderProfileView=ProviderProfileInput & {id:string;updatedAt:string}
export type EnvDefaultSummary=Record<ProviderKind,{provider:string;model:string;configured:boolean;transport?:'realtime'|'sentence'}>
export type SpeechProvider='tencent'|'aliyun'|'local'|'browser'
export const RuntimeSettingsSchema=z.object({
 activeProviders:z.object({llm:id.default('default'),decision:id.default('default'),asr:id.default('default'),tts:id.default('default')}).prefault({}),
 debug:z.object({enabled:flag}).prefault({}),
 decision:z.object({provider:decisionProvider.default('ant'),auth:auth.default('bearer'),useCustom:flag,baseUrl:str.max(1024).default(''),apiKey:key,model:str.max(256).default('lingdt-decision-1.0'),timeoutMs:z.int().min(500).max(15000).default(4000)}).prefault({}),
 llm:z.object({useCustom:flag,baseUrl:str.max(1024).default(''),apiKey:key,model:field,api:z.enum(['chat','responses']).default('chat'),systemPromptExtra:str.max(3000).default(''),timeoutSec:z.int().min(1).max(600).default(45),reasoningEffort:z.enum(['','none','low','medium','high']).default(''),maxOutputTokens:z.int().min(0).max(131072).default(0),maxTokensField:z.enum(['max_tokens','max_completion_tokens']).default('max_tokens')}).prefault({}),
 tencent:z.object({...credentials,useCustom:flag,region:str.regex(/^[a-z0-9-]{1,40}$/).default('ap-beijing')}).prefault({}),
 asr:z.object({...speech,mode:z.enum(['realtime_ws','sentence','browser']).default('realtime_ws'),engineType:z.enum(['16k_zh','16k_en','16k_zh_large']).default('16k_zh'),vadSilenceMs:z.int().min(250).max(2500).default(650),hotwordId:field,hotwordList:str.max(2048).default(''),customizationId:field,replaceTextId:field}).prefault({}),
 tts:z.object({...speech,mode:z.enum(['tencent','browser']).default('tencent'),browserVoice:field,autoPlay:on,autoInterrupt:on,voiceType:z.int().positive().max(2147483647).default(501006),speed:z.number().min(-2).max(6).default(0),volume:z.number().min(-10).max(10).default(0),sampleRate:z.literal([8000,16000,24000]).default(24000),codec:z.enum(['wav','mp3']).default('mp3')}).prefault({})
})
export type RuntimeSettings=z.infer<typeof RuntimeSettingsSchema>
export type PublicSettingsView=RuntimeSettings & {
 profiles:ProviderProfileView[];envDefaults:EnvDefaultSummary;activeAsrProvider:SpeechProvider;activeAsrTransport:'realtime'|'sentence';activeTtsProvider:SpeechProvider
 hasEnvAliyunSpeech:boolean;hasEnvLocalAsr:boolean;hasEnvLocalTts:boolean
 hasEnvDecision:boolean;hasEnvLlm:boolean;hasEnvTencent:boolean;envModel:string;usingCustomLlm:boolean;usingCustomTencent:boolean}
export const ProfileSchema=z.object({name:str.min(1).max(48).default('面试者'),positionId:id.default('java-backend'),candidateId:id.default('new-grad'),companyId:id.default('big-tech'),projectSummary:str.max(3000).default(''),school:str.max(100).default(''),major:str.max(100).default(''),skills:str.max(500).default('')})
export type UserProfile=z.infer<typeof ProfileSchema>
export const CreateInterviewSchema=z.object({focusTopic:str.max(120).optional(),maxRounds:z.int().min(3).max(10).optional(),flow:z.literal('full').optional(),questionMode:z.enum(['bank','ai']).default('bank'),mode:z.enum(['simulation','coaching']),positionId:id,candidateId:id.default('new-grad'),companyId:id.default('big-tech'),interviewerId:id.default('tech-senior'),strategyId:id.default('adaptive'),interaction:z.enum(['standard','immersive','voice','text']).default('standard'),projectSummary:str.max(3000).optional(),practice:z.enum(['normal','topic','weak','project','behavior','random','free']).default('normal'),questionId:id.optional(),freeQuestion:str.max(800).optional()})
export type CreateInterviewInput=z.input<typeof CreateInterviewSchema>
export type InterviewConfig=z.output<typeof CreateInterviewSchema>
export const RevisionSchema=z.object({version:z.int().nonnegative()})
export const SubmitAnswerSchema=RevisionSchema.extend({answer:str.min(1).max(6000),isRevision:flag})
export const AsrSchema=z.object({audioBase64:str.regex(/^[A-Za-z0-9+/]+={0,2}$/).max(3145728),format:z.enum(['wav','pcm']).default('wav')})
export const TtsSchema=z.object({text:str.min(1).max(1800)})
export const RetrievalSchema=z.object({query:str.max(7000).default(''),preferredIds:z.array(id).max(20).default([]),positionId:id.optional(),limit:z.int().min(1).max(20).default(3)})
const named=z.object({id,name:id})
const dict=<T extends z.ZodType>(item:T)=>z.record(id,item)
export const MetaSchema=z.object({positions:dict(named.extend({shortName:id,description:str,tag:str,coreStack:z.array(str),competencies:z.array(named.extend({weight:z.number()})),defaultProject:str})),candidates:z.array(named.extend({difficultyDelta:z.number(),desc:str})),companies:z.array(named.extend({focus:str,pace:str})),interviewers:dict(named.extend({
  greeting:str,role:str,avatar:str,style:str,voiceType:z.number(),
  accent:str.optional(),followUpDepth:str.optional(),tonePrefix:dict(str).optional(),positionIds:z.array(id).optional()
 })),strategies:z.array(named.extend({desc:str}))})
export type Meta=z.infer<typeof MetaSchema>
export const KnowledgeSchema=z.object({id,domain:str,title:str,source:str,version:str,keywords:z.array(str),summary:str,keyPoints:z.array(str)})
export type Knowledge=z.infer<typeof KnowledgeSchema>
export type Citation=Knowledge & {matchedKeywords:string[];score:number}
export const QuestionPhaseSchema=z.enum(['early','mid','late'])
export type QuestionPhase=z.infer<typeof QuestionPhaseSchema>
export const QuestionCategorySchema=z.enum(['intro','tech','project','scenario','behavioral','closing'])
export const RubricTemplateSchema=z.enum(['knowledge','engineering','behavioral'])
export const NextActionSchema=z.enum(['probe_why','stress_test','give_hint','pivot_gracefully','advance_stage'])
export const InterviewerToneSchema=z.enum(['affirm_transition','gentle_correct','direct_probe'])
export type NextAction=z.infer<typeof NextActionSchema>
export type InterviewerTone=z.infer<typeof InterviewerToneSchema>
export const QuestionSchema=z.object({id,category:QuestionCategorySchema.optional(),tags:z.array(str).default([]).optional(),brief:str.max(80).default('').optional(),isBenchmark:z.boolean().optional(),rubricTemplate:RubricTemplateSchema.optional(),phase:QuestionPhaseSchema.default('mid'),positionIds:z.array(id),stage:str,type:str,difficulty:z.number(),title:str,question:str,knowledgeIds:z.array(id),competencyId:id,competencyByPosition:dict(id),isProjectQuestion:z.boolean().optional(),misconceptions:z.array(str),rubric:z.array(z.object({id,label:str,weight:z.number(),keywords:z.array(str)})),followUps:z.object({shallow:str,deep:str,wrong:str}),sampleAnswers:z.object({excellent:str,shallow:str,wrong:str})})
export type Question=z.infer<typeof QuestionSchema>

// Files describe one position. The loader adds the legacy API fields on import.
const requiredText = str.min(1)
export const KnowledgeIndexSchema = z.object({
  title: requiredText, version: requiredText,
  interviewersFile: requiredText, strategiesFile: requiredText,
  positions: z.array(z.object({ id, title: requiredText, file: requiredText, enabled: on })).min(1),
})
export type KnowledgeIndex = z.infer<typeof KnowledgeIndexSchema>
export const StrategiesBundleSchema = MetaSchema.pick({ strategies: true, candidates: true, companies: true })
export type StrategiesBundle = z.infer<typeof StrategiesBundleSchema>
export const InterviewerMapSchema = MetaSchema.shape.interviewers
export type InterviewerMap = z.infer<typeof InterviewerMapSchema>
export const PositionQuestionSchema = QuestionSchema.partial({ positionIds: true, competencyByPosition: true })
export type PositionQuestion = z.infer<typeof PositionQuestionSchema>
export const PositionBundleSchema = z.object({
  position: MetaSchema.shape.positions.valueType,
  knowledge: z.array(KnowledgeSchema).min(1),
  questions: z.array(PositionQuestionSchema).min(1),
})
export type PositionBundle = z.infer<typeof PositionBundleSchema>
const score=z.number().min(0).max(100)
export const DimensionsSchema=z.object({correctness:score,depth:score,logic:score,communication:score,fit:score})
export type Dimensions=z.infer<typeof DimensionsSchema>
export const dimensionNames:Record<keyof Dimensions,string>={correctness:'技术准确性',depth:'专业深度',logic:'逻辑结构',communication:'沟通表达',fit:'岗位匹配'}
export const AnalysisSchema=z.object({dimensions:DimensionsSchema,rubricHits:z.array(str),hasMisconception:z.boolean(),feedback:str.min(1),decision:z.enum(['follow_up','level_up','level_down','coach_hint','next_topic','finish']),decisionReason:str,dynamicFollowUpQuestion:str})
export type Analysis=z.infer<typeof AnalysisSchema> & {source:'llm'|'decision'|'rubric';quickScore?:number;buzzwordOnly?:boolean;statusTags?:string[];nextAction?:NextAction;tone?:InterviewerTone;commentaryVersion?:number;commentaryStatus?:'pending'|'ready'|'failed';totalScore:number;prevScore?:number;hitLabels:string[];missedLabels:string[];ragHits:Citation[];sampleAnswer:string;misconceptions:string[]}
export type Turn={questionId:string;question:string;title:string;answer:string;competencyId:string;analysis:Analysis}
export type StoredPositionBundle=PositionBundle & {builtin:boolean;updatedAt?:string}
export const GeneratePositionSchema=z.object({title:str.min(2).max(80),requirements:str.min(4).max(3000)})
export type DecisionTrace={action?:NextAction;tone?:InterviewerTone;quickScore?:number;scoringLatencyMs?:number;candidateCount?:number;used:boolean;fallback:boolean;latencyMs:number;modelLatencyMs?:number;chosenId?:string;confidence?:number;phase:QuestionPhase;reason:string}
export type ServerDebugMeta={serverMs:number;llmMs?:number;decision?:DecisionTrace;questionMode?:'bank'|'ai';questionSource?:'decision'|'phase-random'|'ai-realtime'|'ai-generative'|'bank-fallback'}
export type InterviewSessionDto={generativeState?:{focusTopic?:string;coveredTopics:string[];weakSpots:string[]};dialogue?:{phase:'intro'|'interview'|'questions'|'closing';scoredTurns:number};debugMeta?:ServerDebugMeta;id:string;version:number;config:InterviewConfig;startedAt:string;status:'in_progress'|'completed';current:{openEnded?:boolean;bridgePrompt?:string;questionStatus?:'ready'|'generating';questionId:string;question:string;stage:string;index:number;total:number;followUp:number}|null;history:{question:string;answer:string}[];pendingAnswer?:string;coachAnalysis?:Analysis;reportId?:string}
export type ReportSummary={id:string;date:string;config:InterviewConfig;positionName:string;durationSec:number;overallScore:number;grade:string;dimensions:Dimensions;weakTopics:string[];turnCount:number}
export type ReportDto=ReportSummary & {turns:Turn[];highlights:string[];improvements:string[];recommendation:string;summarySource:'llm'|'rubric'}
export type WeakTopic={questionId:string;title:string;score:number;positionId:string}
export type Dashboard = {
  count: number
  minutes: number
  average: number | null
  recent: ReportSummary[]
  weakTopics: WeakTopic[]
  positionCounts: Record<string, number>
  topPositionId: string
}
export type Progress = Omit<Dashboard, 'topPositionId'> & {
  positionId: string
  trend: ReportSummary[]
  dimensions: Dimensions | null
  competencies: { id: string; name: string; score: number | null }[]
}
