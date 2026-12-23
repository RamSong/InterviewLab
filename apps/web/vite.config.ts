import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const { PORT, HOST } = loadEnv(mode, '../../', ['PORT', 'HOST'])
  const target = `http://${HOST && HOST !== '0.0.0.0' ? HOST : '127.0.0.1'}:${PORT || 3000}`
  return {
    plugins: [react()],
    server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': { target }, '/ws': { target, ws: true } } },
    build: {
      rollupOptions: {
        onwarn(warning, warn) {
          // Zod mentions @__PURE__ in documentation comments, outside executable annotations.
          if (warning.code === 'INVALID_ANNOTATION' && warning.id && /[\\/]node_modules[\\/]zod[\\/]/.test(warning.id)) return
          warn(warning)
        },
        output: {
          manualChunks(id) {
            const name = id.replaceAll('\\', '/').split('/node_modules/').at(-1)?.split('/')[0]
            if (name === 'react' || name === 'react-dom' || name === 'scheduler') return 'react-vendor'
            if (name === 'lucide-react') return 'icons'
            if (name === 'zod') return 'zod'
          },
        },
      },
    },
  }
})
