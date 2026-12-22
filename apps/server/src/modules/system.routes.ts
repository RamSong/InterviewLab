import type { FastifyInstance } from 'fastify'
import { openApi } from './openapi'
import { z } from 'zod'
import type { Store } from '../database/db'
import { Settings } from '../config/settings'
import { chatCompletionText, listModels } from '../providers/llm'
import { resolveAppId } from '../providers/tc3'
import { AppError } from '../errors'
import { probeDecisionModel } from '../providers/decision'
import { ActivateProviderSchema, RuntimeSettingsSchema } from '@interviewlab/shared'
const probe = z.object({
  profileId: z.string().min(1).max(100).optional(),
  settings: RuntimeSettingsSchema.optional(),
  message: z.string().trim().min(1).max(500).default('请简短回复连接成功。'),
  target: z.enum(['asr', 'tts', 'tencent']).default('tencent'),
})
export function systemRoutes(app: FastifyInstance, store: Store) {
  const spec = openApi()
  app.get('/api/v1/openapi.json', async () => spec)
  app.get('/api/v1/health', async () => ({ status: 'ok' }))
  app.get('/api/v1/settings', async (r) => new Settings(store, r.owner).public())
  app.put('/api/v1/settings', async (r) =>
    new Settings(store, r.owner).save(RuntimeSettingsSchema.parse(r.body)),
  )
  app.post('/api/v1/settings/reset', async (r) => new Settings(store, r.owner).reset())
  type WithId = { Params: { id: string } }
  app.post('/api/v1/settings/providers', async (r) => {
    const { activate } = z.object({ activate: z.boolean().default(false) }).parse(r.body)
    return new Settings(store, r.owner).saveProfile(r.body, undefined, activate)
  })
  app.put<WithId>('/api/v1/settings/providers/:id', async (r) =>
    new Settings(store, r.owner).saveProfile(r.body, r.params.id),
  )
  app.delete<WithId>('/api/v1/settings/providers/:id', async (r) =>
    new Settings(store, r.owner).deleteProfile(r.params.id),
  )
  app.post('/api/v1/settings/providers/activate', async (r) => {
    const { kind, id } = ActivateProviderSchema.parse(r.body)
    return new Settings(store, r.owner).activateProfile(kind, id)
  })
  app.post('/api/v1/settings/test-decision', async (r) => {
    const { settings, profileId } = probe.parse(r.body ?? {})
    return probeDecisionModel(
      new Settings(store, r.owner).effective(
        settings,
        profileId ? { kind: 'decision', id: profileId } : undefined,
      ).decision,
    )
  })
  app.post('/api/v1/settings/llm-models', async (r) => {
    const { settings, profileId } = probe.parse(r.body ?? {})
    return {
      models: await listModels(
        new Settings(store, r.owner).effective(
          settings,
          profileId || settings?.llm.useCustom ? { kind: 'llm', id: profileId ?? 'default' } : undefined,
        ).llm,
      ),
    }
  })
  app.post('/api/v1/settings/test-llm', async (r) => {
    const { settings, message, profileId } = probe.parse(r.body ?? {}),
      start = Date.now()
    const eff = new Settings(store, r.owner).effective(
      settings,
      profileId ? { kind: 'llm', id: profileId } : undefined,
    ).llm
    if (!eff.baseUrl || !eff.model)
      return {
        local: true,
        elapsedMs: 0,
        reply:
          '当前未配置大语言模型。面试使用岗位题库，未配置决策模型时按阶段随机抽题，通过本地知识库 RAG 匹配生成评分与建议。',
      }
    const reply = await chatCompletionText(eff, '你是面试练习助手。请简洁回应。', message)
    return { reply, elapsedMs: Date.now() - start }
  })
  app.post('/api/v1/settings/query-appid', async (r) => {
    const { settings, target, profileId } = probe.parse(r.body ?? {}),
      config = new Settings(store, r.owner).effective(
        settings,
        profileId && target !== 'tencent' ? { kind: target, id: profileId } : undefined,
      )[target]
    try {
      return { appId: await resolveAppId({ ...config, appId: '' }) }
    } catch {
      throw new AppError('查询失败，请检查腾讯云密钥与 CAM GetUserAppId 权限', 502, 'CAM_FAILED')
    }
  })
}
