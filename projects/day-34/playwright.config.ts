import {defineConfig} from '@playwright/test'
export default defineConfig({
  testMatch:['**/travel.spec.ts','**/monitor.spec.ts'],use:{baseURL:'http://127.0.0.1:3100'},
  webServer:{cwd:'apps/api',command:'node --import ../../tests/polza-stub.mjs dist/main.js',env:{MONITOR_TOKEN:'monitor-e2e-test-token-1234567890',METRICS_PORT:'0',NODE_ENV:'production',HOST:'127.0.0.1',PORT:'3100'},url:'http://127.0.0.1:3100/api/v1/health'}
})
