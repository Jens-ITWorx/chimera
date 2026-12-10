'use strict';
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './test/browser',
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  use: {
    browserName: 'chromium',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
