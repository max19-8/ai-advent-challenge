import {test} from 'node:test'
import {scenarios} from './scenarios.ts'
for (const [name,fn] of Object.entries(scenarios)) test(name,async()=>{await fn()})
