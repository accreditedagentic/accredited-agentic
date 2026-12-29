import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { include: ['packages/sdk-typescript/test/**/*.test.ts'], environment: 'node' },
})
