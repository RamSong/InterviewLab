import { createRoot } from 'react-dom/client'
import './themes/tokens.css'
import './styles.css'
import { DEFAULT_THEME_ID, loadActiveTheme, switchTheme } from './themes/registry'
import { App } from './App'

const root = createRoot(document.getElementById('root')!)
loadActiveTheme()
  .then((theme) => root.render(<App theme={theme} />))
  .catch(() => {
    root.render(
      <main className="workspace-loading" role="alert">
        暂时无法加载界面主题。
        <button className="btn" onClick={() => window.location.reload()}>
          重新加载
        </button>
        <button className="btn" onClick={() => switchTheme(DEFAULT_THEME_ID)}>
          恢复默认主题
        </button>
      </main>,
    )
  })
