import {defineConfig} from '@playwright/test'
export default defineConfig({
  testMatch:'**/travel.spec.ts',use:{baseURL:'http://127.0.0.1:3100'},
  webServer:{cwd:'apps/api',command:'node --import ../../tests/polza-stub.mjs dist/main.js',env:{NODE_ENV:'production',HOST:'127.0.0.1',PORT:'3100'},url:'http://127.0.0.1:3100/api/v1/health'}
})
