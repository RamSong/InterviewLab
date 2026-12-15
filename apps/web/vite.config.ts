import {defineConfig,loadEnv} from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig(({mode})=>{
 const {PORT, HOST}=loadEnv(mode,'../../',['PORT','HOST'])
 const target=`http://${HOST && HOST!=='0.0.0.0'?HOST:'127.0.0.1'}:${PORT||3000}`
 return {plugins:[react()],server:{host:'127.0.0.1',port:5173,strictPort:true,proxy:{'/api':{target},'/ws':{target,ws:true}}}}
})
