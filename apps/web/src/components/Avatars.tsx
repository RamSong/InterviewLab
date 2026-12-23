import { useId } from 'react'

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
export function YouthAvatar(props: Props) { return <Portrait {...props} /> }
export function InterviewerAvatar(props: Props) { return <Portrait {...props} formal /> }
