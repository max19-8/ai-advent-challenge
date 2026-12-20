// Loaded only by Playwright's server process. No real secrets, quota or calls.
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const dir=mkdtempSync(join(tmpdir(),'travel-browser-'))
process.env.DATA_DIR=dir
process.env.POLZA_API_KEY='test-only'
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}))
import {provider} from './provider.mjs'
globalThis.fetch=provider
