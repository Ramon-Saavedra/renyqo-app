const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: './scenarios',
  testMatch: '**/*.spec.cjs',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  failOnFlakyTests: true,
  timeout: 60000,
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
  outputDir: '/tmp/browser-artifacts',
  use: {
    baseURL: 'https://cross-stack.test:3443',
    locale: 'de-DE',
    ignoreHTTPSErrors: false,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
