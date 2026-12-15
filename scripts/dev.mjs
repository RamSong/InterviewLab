import {spawn} from 'node:child_process'
import {createRequire} from 'node:module'
import {dirname,resolve} from 'node:path'
const web=createRequire(resolve('apps/web/package.json'))
const children=[spawn(process.execPath,['--watch','--import','tsx','apps/server/src/server.ts'],{stdio:'inherit'}),spawn(process.execPath,[resolve(dirname(web.resolve('vite/package.json')),'bin/vite.js')],{cwd:'apps/web',stdio:'inherit'})]
let stopped=false
function shutdown(code){if(stopped)return;stopped=true;process.exitCode=code;for(const p of children)p.kill()}
for(const child of children)child.once('exit',code=>shutdown(code??1))
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>shutdown(0))
