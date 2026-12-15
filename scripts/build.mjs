import {build} from 'esbuild'
await build({entryPoints:['apps/server/src/server.ts'],outfile:'apps/server/dist/server.mjs',platform:'node',target:'node26',format:'esm',bundle:true,external:['node:*'],banner:{js:`import {createRequire as _createRequire} from 'node:module';const require=_createRequire(import.meta.url);`},logLevel:'info'})
