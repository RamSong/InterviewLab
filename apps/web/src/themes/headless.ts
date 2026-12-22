import { useState } from 'react'
import { api } from '../lib/api'
import type { ThemeHomeProps, ThemeSetupProps } from './types'

export function useHomeModel({
  meta,
  profile,
  dashboard,
}: Pick<ThemeHomeProps, 'meta' | 'profile' | 'dashboard'>) {
  const weak = dashboard?.weakTopics[0]
  const level = meta.candidates.find((c) => c.id === profile.candidateId)?.name
  const bio = [profile.school, profile.major, level].filter(Boolean).join(' · ')
  const minutes = dashboard?.minutes ?? 0
  const durationLabel = minutes >= 60 ? `${(minutes / 60).toFixed(1)}h` : `${minutes} 分钟`
  const stats: [string, string | number][] = [
    ['面试次数', dashboard?.count ?? 0],
    ['累计训练', durationLabel],
    ['最近评分', dashboard?.recent[0]?.overallScore ?? '—'],
  ]
  return { weak, level, bio, minutes, durationLabel, stats, recent: dashboard?.recent ?? [] }
}

const topicChoices: Record<string,string[]> = {
  'java-backend': ['Redis 高并发', 'JVM 调优与排查', '分布式事务与幂等'],
  'web-frontend': ['React 渲染优化', '首屏白屏排查', 'Vite 与工程化'],
  'ai-algorithm': ['RAG 召回率调优', 'LoRA 与显存估算', 'vLLM 推理加速'],
}
export function useSetupController({ meta, profile, mode, onStart, refresh }: Omit<ThemeSetupProps, 'busy'>) {
  const [modal, setModal] = useState(false)
  const [questionMode, setQuestionMode] = useState<'ai' | 'bank'>('bank')
  const [probe, setProbe] = useState('')
  const [checking, setChecking] = useState(false)
  const core = Object.values(meta.positions).slice(0, 3)
  async function checkBank() {
    setQuestionMode('bank')
    if (checking) return
    setChecking(true)
    const fallback = '决策模型不可用，将按前、中、后期随机抽题'
    try {
      const result = await api<{ ok: boolean; latencyMs: number }>('/decision/probe', {})
      setProbe(result.ok ? `智能决策模型已就绪（${result.latencyMs} ms） · 按阶段动态选题` : fallback)
    } catch {
      setProbe(fallback)
    } finally {
      setChecking(false)
    }
  }
  const coaching = mode === 'coaching'
  const [advanced, setAdvanced] = useState(false)
  const [focusTopic, setFocusTopic] = useState('')
  const [chosen, setChosen] = useState(
    Object.hasOwn(meta.positions, profile.positionId)
      ? profile.positionId
      : (Object.keys(meta.positions)[0] ?? profile.positionId),
  )
  const [interaction, setInteraction] = useState<'standard' | 'immersive'>('standard')
  const [candidateId, setCandidate] = useState(profile.candidateId)
  const [companyId, setCompany] = useState(profile.companyId)
  const [selectedInterviewer, setInterviewer] = useState(coaching ? 'coach' : 'tech-senior')
  const [strategyId, setStrategy] = useState('adaptive')
  const [projectSummary, setProject] = useState(profile.projectSummary)
  const strategy = meta.strategies.find((item) => item.id === strategyId)
  const company = meta.companies.find((item) => item.id === companyId)
  const candidate = meta.candidates.find((item) => item.id === candidateId)
  const positionId = Object.hasOwn(meta.positions, chosen) ? chosen : core[0].id
  const topics = topicChoices[positionId] ?? meta.positions[positionId].coreStack.slice(0,3)
  function setPosition(next:string) {
    if (next !== positionId && topics.includes(focusTopic)) setFocusTopic('')
    setChosen(next)
  }
  const other = !core.some((p) => p.id === positionId)
  const position = meta.positions[positionId]
  const interviewers = Object.values(meta.interviewers).filter(
    (person) => !person.positionIds?.length || person.positionIds.includes(positionId),
  )
  const interviewer = interviewers.find((person) => person.id === selectedInterviewer) ?? interviewers[0]
  const interviewerId = interviewer?.id ?? selectedInterviewer
  const roleLabel = coaching ? '选择训练岗位' : '选择面试岗位'
  function start() {
    onStart({
      questionMode,
      ...(questionMode === 'ai' && focusTopic.trim() && {focusTopic: focusTopic.trim()}),
      positionId,
      mode,
      interaction,
      candidateId,
      companyId,
      interviewerId,
      strategyId,
      projectSummary,
    })
  }
  return {
    coaching,
    core,
    modal,
    setModal,
    questionMode,
    setQuestionMode,
    focusTopic, setFocusTopic, topics,
    probe,
    checking,
    checkBank,
    advanced,
    setAdvanced,
    positionId,
    setPosition,
    other,
    position,
    interaction,
    setInteraction,
    candidateId,
    setCandidate,
    candidate,
    companyId,
    setCompany,
    company,
    interviewers,
    interviewerId,
    setInterviewer,
    strategyId,
    setStrategy,
    strategy,
    projectSummary,
    setProject,
    roleLabel,
    start,
    interviewer,
    refresh,
    meta,
  }
}

export type SetupController = ReturnType<typeof useSetupController>
