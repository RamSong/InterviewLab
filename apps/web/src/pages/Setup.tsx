import { useId, useState, type FormEvent } from 'react'
import { Dropdown, type DropdownOption } from '../components/Dropdown'
import { ArrowRight, ChevronDown, SlidersHorizontal } from 'lucide-react'
import type { Meta, UserProfile } from '@interviewlab/shared'
import { navigation } from '../components/Icons'
import { PositionModal } from '../components/PositionModal'
import { api } from '../lib/api'

import { useSetupController, type SetupController } from '../themes/headless'
import type { ThemeSetupProps } from '../themes/types'
type Choice = DropdownOption
type FieldProps = {
  label: string
  value: string
  options: Choice[]
  onSelect: (value: string) => void
}

function Select({ label, value, options, onSelect }: FieldProps) {
  const labelId = useId()
  return (
    <div className="field-group form-field">
      <span className="field-label" id={labelId}>
        {label}
      </span>
      <Dropdown ariaLabelledBy={labelId} value={value} options={options} onChange={onSelect} />
    </div>
  )
}

export function PositionSelect({
  meta,
  value,
  onSelect,
}: {
  meta: Meta
  value: string
  onSelect: FieldProps['onSelect']
}) {
  const options = Object.values(meta.positions).map(({ id, name, tag }) => ({
    id,
    name,
    meta: tag || undefined,
  }))
  return <Select label="目标岗位" options={options} value={value} onSelect={onSelect} />
}

function Segments({ label, value, options, onSelect }: FieldProps) {
  return (
    <div className="field-group" role="group" aria-label={label}>
      <div className="field-label">{label}</div>
      <div className="segmented">
        {options.map((option) => (
          <button
            key={option.id}
            className={`seg-btn ${option.id === value ? 'selected' : ''}`}
            aria-pressed={option.id === value}
            onClick={() => onSelect(option.id)}
          >
            {option.name}
          </button>
        ))}
      </div>
    </div>
  )
}

export function Interaction({
  value,
  onSelect,
}: {
  value: 'standard' | 'immersive'
  onSelect: (value: 'standard' | 'immersive') => void
}) {
  return (
    <div className="interaction-choice">
      <Segments
        label="交互方式"
        value={value}
        onSelect={(id) => onSelect(id === 'immersive' ? 'immersive' : 'standard')}
        options={[
          { id: 'standard', name: '标准模式（语音 + 文字）' },
          { id: 'immersive', name: '沉浸模式（纯语音）' },
        ]}
      />
      <p className="option-hint">
        {value === 'immersive'
          ? '面试官自动读题。点击麦克风作答，说完后点击提交。'
          : '可以直接打字，也可以用语音输入，转写后可编辑。'}
      </p>
    </div>
  )
}

function CoachingPreview({ position }: { position: Meta['positions'][string] }) {
  return (
    <aside className="card coaching-preview-panel">
      <h2>实时反馈机制</h2>
      <ol className="coaching-steps">
        <li>
          <strong>边答边检查</strong>
          <span>输入或语音转写时，检查回答长度、逻辑和举例。</span>
        </li>
        <li>
          <strong>逐轮诊断</strong>
          <span>提交后暂停，查看五维评分、命中要点和遗漏项。</span>
        </li>
        <li>
          <strong>对照参考</strong>
          <span>展开知识来源和参考回答，找到可以补充的细节。</span>
        </li>
        <li>
          <strong>重答对比</strong>
          <span>修改后再次提交，对比分数变化，确认后继续。</span>
        </li>
      </ol>
      <section className="coaching-weights-box">
        <h2>
          岗位能力权重 <span>{position.shortName}</span>
        </h2>
        {position.competencies.map(({ id, name, weight }) => (
          <div className="meter-row" key={id}>
            <div className="meter-head">
              <span>{name}</span>
              <span className="tabular">{weight}%</span>
            </div>
            <div className="meter-track">
              <div className="meter-fill" style={{ width: `${weight}%` }} />
            </div>
          </div>
        ))}
      </section>
    </aside>
  )
}

export function PositionChoices({ controller }: { controller: SetupController }) {
  const { roleLabel, coaching, core, positionId, setPosition, other, position, setModal, modal, refresh } =
    controller
  return (
    <>
      <div className="field-group" role="group" aria-label={roleLabel}>
        <div className="field-label">{roleLabel}</div>
        <div className={coaching ? 'coaching-role-list' : 'grid-3 position-grid'}>
          {core.map((pos) => (
            <button
              type="button"
              key={pos.id}
              className={`select-card ${coaching ? 'coaching-role-item' : 'position-card'} ${positionId === pos.id ? 'selected' : ''}`}
              aria-pressed={positionId === pos.id}
              onClick={() => setPosition(pos.id)}
            >
              {coaching ? (
                <>
                  <span className="radio-dot" aria-hidden="true" />
                  <span>
                    <strong>{pos.name}</strong>
                    <span className="row-detail">
                      {pos.competencies
                        .slice(0, 2)
                        .map((item) => item.name)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className="pill">{pos.tag}</span>
                </>
              ) : (
                <>
                  <span className="select-card-head">
                    <span>{pos.shortName}</span>
                    <span className="radio-dot" aria-hidden="true" />
                  </span>
                  <span className="position-card-name">{pos.name}</span>
                  <span className="pill">{pos.tag}</span>
                  <span className="row-detail">{pos.description}</span>
                </>
              )}
            </button>
          ))}
          <button
            type="button"
            aria-haspopup="dialog"
            aria-pressed={other}
            className={`select-card other-position ${other ? 'selected' : ''}`}
            onClick={() => setModal(true)}
          >
            <span className="select-card-head">
              其他{other ? ` · ${position.shortName}` : ''}
              <span aria-hidden="true">＋</span>
            </span>
            <span className="row-detail">选择或创建自定义岗位</span>
          </button>
        </div>
      </div>
      {modal && (
        <PositionModal
          refresh={refresh}
          close={() => setModal(false)}
          select={(id) => {
            setPosition(id)
            setModal(false)
          }}
        />
      )}
    </>
  )
}

export function QuestionChoices({ controller }: { controller: SetupController }) {
  const { questionMode, checkBank, setQuestionMode, checking, probe, focusTopic, setFocusTopic, topics } = controller
  return (
    <>
      <div role="group" className="field-group" aria-label="问题模式">
        <div className="question-heading"><span className="field-label">问题模式</span>
          <button type="button" className="btn btn-sm" aria-pressed={questionMode === 'ai'} onClick={() => setQuestionMode(questionMode === 'ai' ? 'bank' : 'ai')}>
            {questionMode === 'ai' ? '已启用生成式' : '启用生成式 AI'}
          </button>
        </div>
        <div className="question-options">
          {(['bank', 'ai'] as const).map((id) => (
            <button
              type="button"
              key={id}
              className={`select-card ${questionMode === id ? 'selected' : ''}`}
              aria-pressed={questionMode === id}
              onClick={() => (id === 'bank' ? void checkBank() : setQuestionMode('ai'))}
            >
              <span className="select-card-head">
                {id === 'ai' ? '生成式面试' : '标准题库'}
                <span className="radio-dot" />
              </span>
              <span className="row-detail">{id === 'ai' ? '结合知识库与回答动态出题' : '按岗位和阶段智能选题'}</span>
            </button>
          ))}
        </div>
        {questionMode === 'ai' && <div className="topic-picker">
          <label className="field-group"><span className="field-label">聚焦主题（可选）</span>
            <input className="input-field" maxLength={120} value={focusTopic} onChange={e=>setFocusTopic(e.target.value)} placeholder="留空时根据岗位和回答调整方向" />
          </label>
          <div>{topics.map(topic=><button key={topic} type="button" className="btn btn-sm" aria-pressed={focusTopic===topic} onClick={()=>setFocusTopic(focusTopic===topic?'':topic)}>{topic}</button>)}</div>
        </div>}
        {questionMode === 'bank' && (
          <div role="status" className="row-detail">
            {checking ? '正在检测智能决策模型…' : probe || '按阶段选题，点击检测决策服务。不可用时随机抽题。'}
          </div>
        )}
      </div>
    </>
  )
}

export function StrategyChoices({ controller }: { controller: SetupController }) {
  const { coaching, meta, strategy, strategyId, setStrategy } = controller
  return (
    <>
      <Segments
        label={coaching ? '实时追问节奏' : '面试策略'}
        options={meta.strategies}
        value={strategyId}
        onSelect={setStrategy}
      />
      <p className="option-hint">{strategy?.desc}</p>
    </>
  )
}

export function AdvancedChoices({
  controller,
  includeStrategy = true,
}: {
  controller: SetupController
  includeStrategy?: boolean
}) {
  const {
    advanced,
    setAdvanced,
    candidateId,
    setCandidate,
    candidate,
    companyId,
    setCompany,
    company,
    interviewers,
    interviewerId,
    setInterviewer,
    projectSummary,
    setProject,
    meta,
    coaching,
  } = controller
  return (
    <>
      <button
        type="button"
        className="advanced-toggle"
        aria-expanded={advanced}
        aria-controls="setup-advanced"
        onClick={() => setAdvanced((open) => !open)}
      >
        <SlidersHorizontal className="icon" />
        <strong>高级选项</strong>
        <ChevronDown className="icon" />
      </button>
      <div className="advanced-panel" id="setup-advanced" hidden={!advanced}>
        <Segments label="候选人级别" options={meta.candidates} value={candidateId} onSelect={setCandidate} />
        {candidate && <p className="option-hint">{candidate.desc}</p>}
        <Segments label="目标企业类型" options={meta.companies} value={companyId} onSelect={setCompany} />
        {company && (
          <p className="option-hint">
            {company.focus} · {company.pace}
          </p>
        )}
        <div className="field-group">
          <div className="field-label">面试官角色</div>
          <div className="grid-2">
            {interviewers.map((person) => (
              <button
                key={person.id}
                className={`select-card ${interviewerId === person.id ? 'selected' : ''}`}
                aria-pressed={interviewerId === person.id}
                onClick={() => setInterviewer(person.id)}
              >
                <span className="select-card-head">
                  {person.name}
                  <span className="radio-dot" />
                </span>
                <span className="row-detail">{person.style}</span>
              </button>
            ))}
          </div>
        </div>
        {!coaching && includeStrategy && <StrategyChoices controller={controller} />}
        <ProjectField value={projectSummary} onChange={setProject} />
      </div>
    </>
  )
}

export function Setup(props: ThemeSetupProps) {
  const { mode, busy } = props
  const controller = useSetupController(props)
  const { coaching, position, strategy, start } = controller
  return (
    <div className={coaching ? 'page-container wide' : 'page-container'}>
      <div className={coaching ? 'coaching-title-row' : undefined}>
        <h1 className="page-h1">{navigation[mode].name}</h1>
        {coaching && <span className="pill pill-outline">逐轮反馈 · 可重答</span>}
      </div>
      <p className="page-subtitle">
        {coaching
          ? '作答时同步查看表达提示。每轮提交后可根据教练建议修改，确认后再进入下一轮。'
          : '先做一分钟自我介绍，再聊技术、项目和团队协作，最后留给你提问。自我介绍和反问不计分，结束后统一查看报告。'}
      </p>
      <div className={coaching ? 'coaching-setup-grid' : undefined}>
        <div className="card setup-options">
          <PositionChoices controller={controller} />
          <Interaction value={controller.interaction} onSelect={controller.setInteraction} />
          <QuestionChoices controller={controller} />
          {coaching && <StrategyChoices controller={controller} />}
          <AdvancedChoices controller={controller} />
          <div className="setup-footer">
            <div>
              <strong>{position?.name}</strong>
              {coaching && <span className="row-detail">每轮确认后继续 · {strategy?.name}</span>}
            </div>
            <button className="btn btn-primary btn-lg" disabled={busy} onClick={start}>
              {busy ? '正在创建…' : coaching ? '进入实时指导' : '开始完整模拟'}
              <ArrowRight className="icon" />
            </button>
          </div>
        </div>
        {coaching && position && <CoachingPreview position={position} />}
      </div>
    </div>
  )
}

export function ProjectField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="field-group form-field">
      <span className="field-label">项目经历（供项目深挖提问）</span>
      <textarea
        className="textarea-field"
        maxLength={3000}
        rows={4}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="介绍项目目标、你的职责、技术选型和实际成果"
      />
    </label>
  )
}

export function Profile({
  profile,
  meta,
  onSave,
}: {
  profile: UserProfile
  meta: Meta
  onSave: (next: UserProfile) => void
}) {
  const [draft, setDraft] = useState(profile)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const update = (key: keyof UserProfile) => (value: string) => {
    setSaved(false)
    setError('')
    setDraft((previous) => ({ ...previous, [key]: value }))
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    if (!draft.name.trim()) return setError('请填写姓名或昵称。')
    setSaving(true)
    setError('')
    try {
      const next = await api<UserProfile>('/profile', draft, 'PUT')
      onSave(next)
      setDraft(next)
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存档案失败，请重试。')
    } finally {
      setSaving(false)
    }
  }
  const fields = [
    ['name', '姓名 / 昵称', 48],
    ['school', '学校', 100],
    ['major', '专业与年级', 100],
    ['skills', '专业技能', 500],
  ] as const
  return (
    <div className="page-container">
      <h1 className="page-h1">个人档案</h1>
      <p className="page-subtitle">保存个人背景、候选人级别与项目经历，创建面试时自动带入。</p>
      <form onSubmit={submit}>
        <fieldset className="card profile-fields" disabled={saving}>
          <div className="grid-2">
            {fields.map(([key, label, max]) => (
              <label key={key} className="field-group form-field">
                <span className="field-label">{label}</span>
                <input
                  className="input-field"
                  maxLength={max}
                  value={draft[key]}
                  required={key === 'name'}
                  onChange={(event) => update(key)(event.target.value)}
                />
              </label>
            ))}
          </div>
          <div className="grid-2">
            <Select
              label="候选人级别"
              options={meta.candidates}
              value={draft.candidateId}
              onSelect={update('candidateId')}
            />
            <Select
              label="目标企业类型"
              options={meta.companies}
              value={draft.companyId}
              onSelect={update('companyId')}
            />
          </div>
          <ProjectField value={draft.projectSummary} onChange={update('projectSummary')} />
          <div className="setup-footer">
            <button type="submit" className="btn btn-primary">
              {saving ? '保存中…' : '保存档案'}
            </button>
            {saved && (
              <span className="profile-saved" role="status">
                个人档案已更新
              </span>
            )}
            {error && (
              <span className="form-error" role="alert">
                {error}
              </span>
            )}
          </div>
        </fieldset>
      </form>
    </div>
  )
}
