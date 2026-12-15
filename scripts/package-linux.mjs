import {cpSync,mkdirSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
const out='release/runtime'
// Only replace build outputs. Never remove local config or data from a reused directory.
for(const name of ['.env','data','uploads','recordings','node_modules'])if(existsSync(join(out,name)))throw new Error('发布目录包含本地配置或数据，请先将其移出发布目录')
mkdirSync(out,{recursive:true})
for(const name of ['public','knowledge'])rmSync(join(out,name),{recursive:true,force:true})
cpSync('apps/server/dist/server.mjs',join(out,'server.mjs'))
cpSync('apps/web/dist',join(out,'public'),{recursive:true})
mkdirSync(join(out,'knowledge'))
for(const file of ['roles.json','questions.json','knowledge.json'])cpSync(join('knowledge',file),join(out,'knowledge',file))
writeFileSync(join(out,'package.json'),JSON.stringify({name:'interviewlab-runtime',private:true,type:'module',engines:{node:'>=26'},packageManager:'pnpm@12.18.0',scripts:{start:'node server.mjs'}},null,2))
console.log('发布包已生成',out)
