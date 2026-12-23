import { useId } from 'react'

import { isCustomAvatar, presets, useAvatar, type AvatarRole } from '../lib/preferences'

export const SELF_AVATAR_PRESETS = presets.self
export const INTERVIEWER_AVATAR_PRESETS = presets.interviewer

type Props = { className?: string }
function Portrait({ className, formal = false }: Props & { formal?: boolean }) {
  const id = useId()
  return <svg className={className} viewBox="0 0 96 96" width="100%" height="100%" aria-hidden="true">
    <defs>
      <linearGradient id={id} x2=".5" y2="1">
        <stop stopColor={formal ? '#1e4fa3' : '#e8f1ff'} />
        <stop offset="1" stopColor={formal ? '#2f6fd6' : '#d4e4ff'} />
      </linearGradient>
      <clipPath id={id+'-crop'}><circle cx="48" cy="48" r="48" /></clipPath>
    </defs>
    <g clipPath={`url(#${id}-crop)`}>
      <rect width="96" height="96" fill={`url(#${id})`} />
      <path fill={formal ? '#192f53' : '#2563eb'} d="M9 96Q12 70 40 67H56Q84 70 87 96Z" />
      <path fill="#f4b38c" d="M39 54h18v17l-9 10-9-10Z" />
      <path fill="#fff" d={formal ? 'M37 65l11 10 11-10 4 5-15 26-15-26Z' : 'M35 68q13 16 26 0L48 88Z'} />
      <path fill={formal ? '#33517c' : '#558dff'} d="M22 71l15-6 11 26 11-26 15 6-10 8 4 4-20 13-20-13 4-4Z" />
      <path fill="#ffcba5" d="M27 39C17 34 20 53 28 52Q34 67 48 67T68 52C76 53 79 34 69 39V28Q49 4 27 28Z" />
      <path fill="#1e2c44" d={formal ? 'M26 44Q16 12 43 11Q65 6 71 24L69 44 63 32 60 23Q50 32 32 31Z' : 'M26 45Q20 35 23 24L17 25Q24 13 37 13L34 8Q53 8 62 15Q77 18 69 44L60 27Q55 34 42 34L46 27Q39 32 30 33Z'} />
      <g fill="#27334a"><ellipse cx="39" cy="44" rx="2" ry="2.6"/><ellipse cx="57" cy="44" rx="2" ry="2.6"/></g>
      <g strokeLinecap="round" fill="none" strokeWidth="1.8">
        <path stroke="#634434" d="M35 38q4-2 8 0m10 0q4-2 8 0" />
        <path stroke="#bb624c" d="M43 55q5 4 10 0" />
        {formal && <path stroke="#27334a" d="M31 41h15v4a7.5 6 0 0 1-15 0ZM50 41h15v4a7.5 6 0 0 1-15 0ZM46 43h4" />}
      </g>
    </g>
  </svg>
}

const colors: Record<string, [string, string, string]> = {
  'self-bob': ['#c9f4ea', '#0d9488', '#243650'],
  'self-glasses': ['#e2dcff', '#6652bb', '#25223c'],
  'self-warm': ['#ffedc8', '#e87536', '#713d2b'],
  'interviewer-woman': ['#eee0f8', '#714692', '#39263e'],
  'interviewer-architect': ['#cbdbe9', '#25405d', '#64748b'],
  'interviewer-hr': ['#ffdfd7', '#b84a61', '#68332d'],
}
export function AvatarVisual({ role, value, className }: Props & { role: AvatarRole; value: string }) {
  const id = useId()
  if (isCustomAvatar(value)) return <img src={value} alt="" aria-hidden="true" className={`avatar-img ${className ?? ''}`} />
  const palette = colors[value]
  const robot = value === 'interviewer-coach'
  const badge = value === 'self-minimal'
  if (!palette && !robot && !badge) return <Portrait className={className} formal={role === 'interviewer'} />
  const [bg, coat, hair] = palette ?? ['#d9e8ff', '#2457ac', '#17366c']
  const glasses = value === 'self-glasses' || value === 'interviewer-architect'
  const long = ['self-bob', 'interviewer-woman', 'interviewer-hr'].includes(value)
  return <svg className={className} viewBox="0 0 96 96" width="100%" height="100%" aria-hidden="true">
    <defs><clipPath id={id}><circle cx="48" cy="48" r="48" /></clipPath></defs>
    <g clipPath={`url(#${id})`}>
      <rect width="96" height="96" fill={bg} />
      {robot ? <>
        <path stroke={coat} strokeWidth="4" d="M48 16v14M14 46v12m68-12v12" />
        <circle cx="48" cy="15" r="5" fill={coat}/>
        <rect x="17" y="26" width="62" height="50" rx="19" fill="white" />
        <rect x="23" y="33" width="50" height="35" rx="14" fill={hair} />
        <path stroke="#5eecde" strokeWidth="5" strokeLinecap="round" d="M37 45v6m22-6v6M43 58q5 4 10 0" />
      </> : badge ? <>
        <circle cx="48" cy="35" r="16" fill={coat}/><path fill={coat} d="M14 88a34 32 0 0 1 68 0Z" />
      </> : <>
        {long && <rect x="19" y="13" width="58" height={value === 'self-bob' ? 50 : 67} rx="25" fill={hair} />}
        {value === 'interviewer-hr' && <circle cx="64" cy="19" r="13" fill={hair} />}
        <path fill={coat} d="M9 98Q15 66 48 66T87 98Z" />
        <path fill="#fff" d={role === 'self' ? 'M32 69Q48 87 64 69Q48 99 32 69' : 'M32 69L48 91L64 69Z'} />
        <rect x="40" y="56" width="16" height="19" rx="7" fill="#edac84" />
        <rect x="26" y="18" width="44" height="49" rx="22" fill="#ffceaa" />
        <path fill={hair} d={long ? 'M24 45Q14 12 48 11Q77 10 72 46L56 25Q49 37 24 45' : 'M25 43L18 22L30 23L28 12Q75 2 71 44L59 27Q45 35 29 30Z'} />
        <g fill="#263249"><circle cx="39" cy="44" r="2.4"/><circle cx="57" cy="44" r="2.4"/></g>
        {glasses && <g fill="none" stroke="#263249" strokeWidth="2"><circle cx="38" cy="44" r="8"/><circle cx="58" cy="44" r="8"/><path d="M46 43h4"/></g>}
        <path d="M42 55q6 6 12 0" fill="none" stroke="#ae5442" strokeWidth="2" strokeLinecap="round" />
      </>}
    </g>
  </svg>
}
export function YouthAvatar(props: Props) {
  return <AvatarVisual {...props} role="self" value={useAvatar('self')} />
}
export function InterviewerAvatar(props: Props) {
  return <AvatarVisual {...props} role="interviewer" value={useAvatar('interviewer')} />
}
