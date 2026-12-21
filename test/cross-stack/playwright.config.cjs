const { defineConfig } = require('@playwright/test');
const suite = require('./suites.cjs').suite(process.env.CROSS_SUITE);
module.exports = defineConfig({
  testDir: './scenarios',
  testMatch: suite.match,
  grep: suite.grep ? new RegExp(suite.grep) : undefined,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  failOnFlakyTests: true,
  timeout: suite.playwrightTimeoutMs ?? 60000,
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
