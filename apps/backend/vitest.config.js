import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // webhook-ssl-monitor.test.js is written for node:test, not vitest; `npm test` runs it separately.
    exclude: ['node_modules/**', 'test/webhook-ssl-monitor.test.js'],
  },
});
