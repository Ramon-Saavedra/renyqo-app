const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: './scenarios',
  testMatch:
    process.env.CROSS_SUITE === 'rental'
      ? '**/*.spec.cjs'
      : '**/infrastructure.spec.cjs',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  failOnFlakyTests: true,
  timeout: 60000,
  expect: { timeout: 15000 },
  reporter: [
    [
      'json',
      {
        outputFile: process.env.CROSS_LIST_ONLY
          ? '/private/discovery.json'
          : '/private/execution.json',
      },
    ],
  ],
  outputDir: '/private/browser-artifacts',
  use: {
    baseURL: 'https://cross-stack.test:3443',
    locale: 'de-DE',
    ignoreHTTPSErrors: false,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
