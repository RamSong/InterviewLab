import { useState } from 'react'
import { PanelLeft } from 'lucide-react'
import { Breadcrumb, NavigationPanel, PreviewToggle, WorkspaceFrame } from '../../../App'
import type { ThemePackage, ThemeRuntimeContext } from '../../types'
import './theme.css'

function MultiAccentShell({ ctx }: { ctx: ThemeRuntimeContext }) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('interviewlab.collapsed') === 'true'
    } catch {
      return false
    }
  })
  function toggle() {
    try {
      localStorage.setItem('interviewlab.collapsed', String(!collapsed))
    } catch {
      /* Tab only. */
    }
    setCollapsed(!collapsed)
  }
  const header = (
    <header className="topbar">
      <div className="topbar-left">
        <button
          className="icon-btn"
          title={collapsed ? '展开侧边栏' : '收起侧边栏'}
          aria-controls="navigation"
          aria-expanded={!collapsed}
          onClick={toggle}
        >
          <PanelLeft className="icon" />
        </button>
        <Breadcrumb ctx={ctx} />
      </div>
      <PreviewToggle ctx={ctx} />
    </header>
  )
  return (
    <WorkspaceFrame
      ctx={ctx}
      className={ctx.page === 'home' ? 'multi-accent-home' : 'multi-accent-shell'}
      header={header}
      collapsed={collapsed}
      sidebar={<NavigationPanel ctx={ctx} hidden={collapsed} />}
    />
  )
}

export default { id: 'multi-accent', Shell: MultiAccentShell } satisfies ThemePackage
