import { spawn, spawnSync } from 'node:child_process'
import { isBuildFresh, OUTPUT_FILES } from './build-stamp.mjs'

if (isBuildFresh()) {
  console.log('构建产物已是最新，跳过 build 直接启动…')
} else {
  console.log('构建输入有变化或产物不完整，开始构建…')
  const windows = process.platform === 'win32'
  const result = spawnSync(windows ? 'cmd.exe' : 'pnpm',
    windows ? ['/d', '/s', '/c', 'pnpm.cmd build'] : ['build'], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

const server = spawn(process.execPath, [OUTPUT_FILES[0]], { stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { if (!server.killed) server.kill(signal) })
}
server.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1)
})
