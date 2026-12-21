import type { ReactNode } from 'react'
import type {
  CreateInterviewInput,
  Dashboard,
  InterviewSessionDto,
  Meta,
  PublicSettingsView,
  UserProfile,
} from '@interviewlab/shared'
import type { Destination } from '../components/Icons'
import type { PracticeId } from '../pages/Training'

export type ThemeId = 'studio-light' | 'obsidian-dark' | 'editorial-paper' | 'xinchuang-gov' | 'xinchuang-ent' | 'multi-accent'
export type ThemeLayoutKind = 'sidebar' | 'topnav' | 'masthead' | 'frameset' | 'portal'
export type PageId = Destination | 'report' | 'live'
export type ThemeManifest = {
  id: ThemeId
  name: string
  tagline: string
  scheme: 'light' | 'dark'
  layout: ThemeLayoutKind
  preview: { chrome: string; canvas: string; card: string; accent: string; radius: number }
  load: () => Promise<{ default: ThemePackage }>
}

export type ThemeHomeProps = {
  profile: UserProfile
  meta: Meta
  dashboard: Dashboard | null
  session: InterviewSessionDto | null
  navigate: (page: Destination) => void
  onResume: () => void
  onReport: (id: string) => void
  onPractice: (positionId: string, questionId: string) => void
}

export type ThemeSetupProps = {
  refresh: () => Promise<void>
  meta: Meta
  profile: UserProfile
  mode: CreateInterviewInput['mode']
  onStart: (config: CreateInterviewInput) => void
  busy: boolean
}

export type ThemeRuntimeContext = Pick<ThemeHomeProps, 'meta' | 'profile' | 'dashboard' | 'session'> & {
  page: PageId
  title: string
  practiceSub: PracticeId | null
  live: boolean
  busy: boolean
  error: string
  mobile: boolean
  small: boolean
  preview: boolean
  trainingProfile: UserProfile
  settings: PublicSettingsView
  navigate: (next: PageId) => void
  setPracticeSub: (sub: PracticeId | null) => void
  openReport: (id: string) => void
  togglePreview: () => void
  clearError: () => void
  refreshDashboard: (nextProfile?: UserProfile) => void
  resumeLive: () => void
  renderPage: () => ReactNode
}

export type ThemePackage = {
  id: ThemeId
  Shell: (props: { ctx: ThemeRuntimeContext }) => ReactNode
  pages?: {
    Home?: (props: ThemeHomeProps) => ReactNode
    Setup?: (props: ThemeSetupProps) => ReactNode
  }
}
