import {
  AudioLines,
  Book,
  History,
  House,
  MessageSquare,
  Settings,
  Target,
  TrendingUp,
  UserRound,
} from 'lucide-react'

export function BrandMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
    </svg>
  )
}

export const navigation = {
  home: { name: '工作台', icon: House },
  simulation: { name: '完整模拟', icon: MessageSquare },
  coaching: { name: '实时指导', icon: AudioLines },
  practice: { name: '专项练习', icon: Target },
  knowledge: { name: '知识中心', icon: Book },
  records: { name: '面试记录', icon: History },
  growth: { name: '能力成长', icon: TrendingUp },
  profile: { name: '个人档案', icon: UserRound },
  settings: { name: '系统设置', icon: Settings },
}
export type Destination = keyof typeof navigation
