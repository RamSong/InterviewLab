import {buildApp} from './app'
import {loadEnv} from './config/env'
const env=loadEnv()
const app=await buildApp(env)
for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>{void app.close()})
try{console.log('InterviewLab',await app.listen({host:env.host,port:env.port}))}catch(e){console.error('启动失败', (e as NodeJS.ErrnoException).code);await app.close();process.exitCode=1}
