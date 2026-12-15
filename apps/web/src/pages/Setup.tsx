import { useState, type FormEvent } from 'react'
import { ArrowRight, ChevronDown, SlidersHorizontal } from 'lucide-react'
import type { CreateInterviewInput, Meta, UserProfile } from '@interviewlab/shared'
import { navigation } from '../components/Icons'
import { api } from '../lib/api'

type Mode = CreateInterviewInput['mode']
type Choice = { id: string; name: string }
type FieldProps = {
  label: string
  value: string
  options: Choice[]
  onSelect: (value: string) => void
}

function Select({ label, value, options, onSelect }: FieldProps) {
  return (
    <label className="field-group form-field">
      <span className="field-label">{label}</span>
      <select className="select-field" value={value} onChange={(event) => onSelect(event.target.value)}>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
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
    name: tag ? `${name}（${tag}）` : name,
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

type SetupProps = {
  meta: Meta
  profile: UserProfile
  mode: Mode
  onStart: (config: CreateInterviewInput) => void
  busy: boolean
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

export function Setup({ meta, profile, mode, onStart, busy }: SetupProps) {
  const coaching = mode === 'coaching'
  const [advanced, setAdvanced] = useState(false)
  const [positionId, setPosition] = useState(
    Object.hasOwn(meta.positions, profile.positionId) ? profile.positionId : Object.keys(meta.positions)[0] ?? profile.positionId,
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
  const position = meta.positions[positionId]
  const interviewers = Object.values(meta.interviewers).filter(
    person => !person.positionIds?.length || person.positionIds.includes(positionId),
  )
  const interviewer = interviewers.find(person => person.id === selectedInterviewer) ?? interviewers[0]
  const interviewerId = interviewer?.id ?? selectedInterviewer
  const roleLabel = coaching ? '选择训练岗位' : '选择面试岗位'
  const strategyControl = (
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
  function start() {
    onStart({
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
  return (
    <div className={coaching ? 'page-container wide' : 'page-container'}>
      <div className={coaching ? 'coaching-title-row' : undefined}>
        <h1 className="page-h1">{navigation[mode].name}</h1>
        {coaching && <span className="pill pill-outline">逐轮反馈 · 可重答</span>}
      </div>
      <p className="page-subtitle">
        {coaching
          ? '作答时同步查看表达提示。每轮提交后可根据教练建议修改，确认后再进入下一轮。'
          : '面试中隐藏评分和提示，结束后统一查看完整评估报告。'}
      </p>
      <div className={coaching ? 'coaching-setup-grid' : undefined}>
        <div className="card setup-options">
          <div className="field-group" role="group" aria-label={roleLabel}>
            <div className="field-label">{roleLabel}</div>
            <div className={coaching ? 'coaching-role-list' : 'grid-3 position-grid'}>
              {Object.values(meta.positions).map((pos) => (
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
            </div>
          </div>
          <Interaction value={interaction} onSelect={setInteraction} />
          {coaching && strategyControl}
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
            <Segments
              label="候选人级别"
              options={meta.candidates}
              value={candidateId}
              onSelect={setCandidate}
            />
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
            {!coaching && strategyControl}
            <ProjectField value={projectSummary} onChange={setProject} />
          </div>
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
      <p className="page-subtitle">保存求职目标与项目经历，下次创建面试时自动使用。</p>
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
          <PositionSelect value={draft.positionId} meta={meta} onSelect={update('positionId')} />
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
