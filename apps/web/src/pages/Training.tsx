import { useEffect, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  CodeXml,
  MessageCircle,
  Search,
  Shuffle,
  Target,
  Users,
} from 'lucide-react'
import type {
  Citation,
  CreateInterviewInput,
  Progress,
  Knowledge,
  Meta,
  Question,
  UserProfile,
} from '@interviewlab/shared'
import { api } from '../lib/api'
import { Dropdown } from '../components/Dropdown'
import { Interaction, PositionSelect, ProjectField } from './Setup'

type TrainingProps = { meta: Meta; profile: UserProfile }
type TrainingAction = (positionId: string, questionId: string) => void
type PracticeProps = TrainingProps & {
  busy: boolean
  onStart: (config: CreateInterviewInput) => void
  active: PracticeId | null
  onSelect: (next: PracticeId | null) => void
}
export const practiceOptions = {
  topic: {
    icon: BookOpen,
    title: '知识点专项',
    description: '从目标岗位的题库选一道题，拆解知识点与评分要点。',
  },
  weak: { icon: Target, title: '薄弱项训练', description: '复习历史面试中的低分题，针对反馈重新作答。' },
  project: {
    icon: CodeXml,
    title: '项目深挖',
    description: '结合项目经历，练习介绍技术选型、难点与解决方案。',
  },
  behavior: { icon: Users, title: '行为面试', description: '用 STAR 结构讲清技术分歧与团队协作经历。' },
  random: { icon: Shuffle, title: '随机刷题', description: '从目标岗位的题库随机抽取一道面试题。' },
  free: { icon: MessageCircle, title: '自由训练', description: '输入想练习的面试问题，作答后获取教练反馈。' },
}

export type PracticeId = keyof typeof practiceOptions

function WeakTopics({ positionId, begin }: { positionId: string; begin: (questionId: string) => void }) {
  const [weak, setWeak] = useState<Progress['weakTopics'] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    api<Progress>(`/progress?positionId=${encodeURIComponent(positionId)}`)
      .then((result) => {
        if (active) setWeak(result.weakTopics)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : '加载失败')
      })
    return () => {
      active = false
    }
  }, [positionId])
  if (error)
    return (
      <p className="form-error" role="alert">
        {error}
      </p>
    )
  if (!weak)
    return (
      <div className="empty-state" role="status">
        加载中…
      </div>
    )
  return (
    <div className="flat-row-list">
      {weak.length === 0 && (
        <div className="empty-state">该岗位暂无薄弱题目，完成面试后可在这里查看推荐练习。</div>
      )}
      {weak.map((item) => (
        <button key={item.questionId} className="flat-row bordered" onClick={() => begin(item.questionId)}>
          <span>
            {item.title}
            <span className="row-detail">{item.score} 分</span>
          </span>
          <ChevronRight className="icon" />
        </button>
      ))}
    </div>
  )
}

export function Practice({ meta, profile, busy, onStart, active: practice, onSelect }: PracticeProps) {
  const [positionId, setPosition] = useState(profile.positionId)
  const [interaction, setInteraction] = useState<'standard' | 'immersive'>('standard')
  const [projectSummary, setProject] = useState(profile.projectSummary)
  const [freeQuestion, setQuestion] = useState('')
  const begin = (questionId?: string) => {
    if (!practice || busy) return
    onStart({
      positionId,
      practice,
      questionId,
      mode: 'coaching',
      interviewerId: 'coach',
      interaction,
      candidateId: profile.candidateId,
      companyId: profile.companyId,
      projectSummary,
      freeQuestion: practice === 'free' ? freeQuestion.trim() : undefined,
    })
  }
  return (
    <div className="page-container">
      <h1 className="page-h1">
        {practice ? <button type="button" className="practice-heading-link" onClick={() => onSelect(null)}>专项练习</button> : '专项练习'}
      </h1>
      <p className="page-subtitle">{practice ? practiceOptions[practice].description : '选择一个场景，逐题练习并获得实时指导。'}</p>
      {!practice ? (
        <div className="grid-2">
          {(Object.keys(practiceOptions) as PracticeId[]).map((id) => {
            const { icon: Icon, title, description } = practiceOptions[id]
            return (
              <button key={id} className="mode-entry-card" onClick={() => onSelect(id)}>
                <Icon className="icon" />
                <span className="mode-entry-head">{title}</span>
                <span className="mode-entry-sub">{description}</span>
              </button>
            )
          })}
        </div>
      ) : (
        <>
          <div className="practice-sub-bar">
            <button type="button" className="btn btn-sm" onClick={() => onSelect(null)}>
              <ArrowLeft className="icon" />
              返回专项练习
            </button>
            <span className="practice-sub-title">{practiceOptions[practice].title}</span>
          </div>
          <div className="card">
            <PositionSelect meta={meta} value={positionId} onSelect={setPosition} />
            <Interaction value={interaction} onSelect={setInteraction} />
            {practice === 'project' && <ProjectField value={projectSummary} onChange={setProject} />}
            {practice === 'free' && (
              <label className="field-group form-field">
                <span className="field-label">面试问题</span>
                <textarea
                  className="textarea-field"
                  maxLength={800}
                  value={freeQuestion}
                  placeholder="输入要回答的问题"
                  onChange={(e) => setQuestion(e.target.value)}
                />
              </label>
            )}
            {practice === 'topic' ? (
              <Library
                key={positionId}
                positionId={positionId}
                tab="questions"
                onPractice={(_, id) => begin(id)}
              />
            ) : practice === 'weak' ? (
              <WeakTopics key={positionId} positionId={positionId} begin={begin} />
            ) : (
              <button
                className="btn btn-primary"
                disabled={busy || (practice === 'free' && !freeQuestion.trim())}
                onClick={() => begin()}
              >
                {busy ? '正在创建…' : '开始练习'} <ArrowRight className="icon" />
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

const tabs = { positions: '岗位知识', questions: '面试题库', rag: 'RAG 检索验证' }
type Tab = keyof typeof tabs
export function KnowledgeCenter({
  meta,
  profile,
  onPractice,
}: TrainingProps & { onPractice: TrainingAction }) {
  const [tab, setTab] = useState<Tab>('positions')
  const [positionId, setPosition] = useState(profile.positionId)
  const position = meta.positions[positionId]
  return (
    <div className="page-container">
      <h1 className="page-h1">知识中心</h1>
      <p className="page-subtitle">浏览岗位知识、查找面试题，或通过检索验证参考资料。</p>
      <div className="tabs-inline">
        {(Object.keys(tabs) as Tab[]).map((id) => (
          <button
            className={`tab-btn ${tab === id ? 'active' : ''}`}
            key={id}
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
          >
            {tabs[id]}
          </button>
        ))}
      </div>
      <PositionSelect meta={meta} value={positionId} onSelect={setPosition} />
      {tab === 'positions' && position && (
        <div className="card position-summary">
          <div className="mode-entry-head">
            {position.name}
            <button className="btn btn-sm" onClick={() => setTab('questions')}>
              查看题库
              <ChevronRight className="icon" />
            </button>
          </div>
          <p>{position.description}</p>
          <div className="topic-tags">
            {position.coreStack.map((item) => (
              <span className="pill" key={item}>
                {item}
              </span>
            ))}
          </div>
        </div>
      )}
      {tab === 'rag' ? (
        <Retrieval key={positionId} positionId={positionId} />
      ) : (
        <Library key={`${positionId}-${tab}`} {...{ positionId, tab, onPractice }} />
      )}
    </div>
  )
}

type LibraryProps = { positionId: string; tab: Exclude<Tab, 'rag'>; onPractice: TrainingAction }
function Library({ positionId, tab, onPractice }: LibraryProps) {
  const [catalog, setCatalog] = useState<{ questions: Question[]; knowledge: Knowledge[] } | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [query, setQuery] = useState('')
  const [type, setType] = useState('')
  useEffect(() => {
    let active = true
    const suffix = `?positionId=${encodeURIComponent(positionId)}`
    Promise.all([api<Question[]>(`/questions${suffix}`), api<Knowledge[]>(`/knowledge${suffix}`)])
      .then(([questions, knowledge]) => {
        if (active) setCatalog({ questions: questions.filter(q => q.category !== 'intro' && q.category !== 'closing'), knowledge })
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : '加载失败')
      })
    return () => {
      active = false
    }
  }, [positionId, retry])
  if (error)
    return (
      <div role="alert" className="form-error">
        {error}{' '}
        <button
          className="btn btn-sm"
          onClick={() => {
            setError('')
            setRetry((count) => count + 1)
          }}
        >
          重试
        </button>
      </div>
    )
  if (!catalog)
    return (
      <div className="empty-state" role="status">
        加载中…
      </div>
    )
  const matches = (parts: string[]) => parts.join(' ').toLowerCase().includes(query.trim().toLowerCase())
  const knowledge = catalog.knowledge.filter((k) =>
    matches([k.title, k.summary, ...k.keyPoints, ...k.keywords]),
  )
  const category = (q: Question) => q.category ?? (q.isProjectQuestion || q.type === '项目深挖题' ? 'project' : q.type === '行为面试题' ? 'behavioral' : q.type === '场景应用题' ? 'scenario' : 'tech')
  const questions = catalog.questions.filter(
    (q) =>
      (!type || type === category(q)) &&
      (matches([q.title, q.question, ...(q.tags ?? []), ...q.rubric.map((r) => r.label)]) ||
        knowledge.some((k) => q.knowledgeIds.includes(k.id))),
  )
  const ask = tab === 'questions'
  return (
    <>
      <div className="library-filters">
        <input
          type="search"
          className="input-field"
          aria-label={ask ? '搜索面试题目' : '搜索岗位知识'}
          placeholder={ask ? '搜索技术术语、知识点或面试题目…' : '搜索知识点或关键词…'}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {ask && (
          <Dropdown ariaLabel="按题型筛选" align="end" className="library-type-select" value={type} onChange={setType}
            options={[
              { id: '', name: '全部题型' },
              { id: 'tech', name: '技术原理' }, { id: 'project', name: '项目深挖' },
              { id: 'scenario', name: '业务场景' }, { id: 'behavioral', name: '团队协作' },
            ]} />
        )}
      </div>
      <div className="flat-row-list">
        {ask
          ? questions.map((q) => (
              <div className="library-item" key={q.id}>
                <details>
                  <summary>
                    <strong>{q.title}</strong>
                    {q.tags?.slice(0, 3).map(tag => <span className="pill" key={tag}>{tag}</span>)}
                    <span className="row-detail">
                      {q.type} · 难度 L{q.difficulty} ·{' '}
                      {q.rubric
                        .map((r) => r.label)
                        .slice(0, 2)
                        .join(' / ')}
                    </span>
                  </summary>
                  <p>{q.question}</p>
                  <div className="field-label">考察要点</div>
                  <ul>
                    {q.rubric.map((r) => (
                      <li key={r.id}>{r.label}</li>
                    ))}
                  </ul>
                  {q.misconceptions.length > 0 && <p>常见误区 · {q.misconceptions.join('、')}</p>}
                  {q.sampleAnswers.excellent && (
                    <details>
                      <summary>参考回答</summary>
                      <p>{q.sampleAnswers.excellent}</p>
                    </details>
                  )}
                </details>
                <button className="btn btn-sm" onClick={() => onPractice(positionId, q.id)}>
                  去练习
                </button>
              </div>
            ))
          : knowledge.map((k) => (
              <details key={k.id} className="library-item">
                <summary>
                  <strong>{k.title}</strong>
                  <span className="row-detail">
                    {k.domain} · {k.keywords.join(' / ')}
                  </span>
                </summary>
                <Reference item={k} />
                {catalog.questions
                  .filter((q) => q.knowledgeIds.includes(k.id))
                  .map((q) => (
                    <button className="flat-row" key={q.id} onClick={() => onPractice(positionId, q.id)}>
                      <span>练习 · {q.title}</span>
                      <ChevronRight className="icon" />
                    </button>
                  ))}
              </details>
            ))}
        {!(ask ? questions : knowledge).length && (
          <div className="empty-state">没有匹配的内容，请尝试其他关键词或岗位。</div>
        )}
      </div>
    </>
  )
}

function Reference({ item }: { item: Knowledge }) {
  return (
    <>
      <p>{item.summary}</p>
      <ul>
        {item.keyPoints.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
      <span className="row-detail">
        来源 · {item.source} · {item.version}
      </span>
    </>
  )
}

function Retrieval({ positionId }: { positionId: string }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Citation[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!query.trim() || busy) return
    setBusy(true)
    setResults(null)
    setError('')
    try {
      setResults(await api<Citation[]>('/retrieve', { query, positionId, limit: 5 }))
    } catch (err) {
      setError(err instanceof Error ? err.message : '检索失败，请重试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <form className="library-filters" onSubmit={submit}>
        <input
          className="input-field"
          aria-label="检索问题"
          type="search"
          maxLength={7000}
          disabled={busy}
          value={query}
          placeholder="输入技术问题，查看匹配的知识来源…"
          onChange={(event) => {
            setQuery(event.target.value)
            setResults(null)
            setError('')
          }}
        />
        <button className="btn btn-primary" disabled={busy || !query.trim()}>
          <Search className="icon" />
          {busy ? '检索中…' : '检索'}
        </button>
      </form>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {results?.length === 0 && (
        <div role="status" className="empty-state">
          没有匹配的知识，请更换关键词。
        </div>
      )}
      {results?.map((item) => (
        <article className="card position-summary" key={item.id}>
          <div className="mode-entry-head">
            {item.title}
            <span className="pill tabular">匹配度 {Math.round(item.score * 100)}%</span>
          </div>
          {item.matchedKeywords.length > 0 && (
            <span className="row-detail">命中关键词 · {item.matchedKeywords.join('、')}</span>
          )}
          <Reference item={item} />
        </article>
      ))}
    </>
  )
}
