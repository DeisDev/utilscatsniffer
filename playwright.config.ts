import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  use: {
    baseURL: 'http://localhost:4321',
    channel: 'msedge',
    // A test tone stands in for the microphone.
    launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  },
  webServer: { command: 'npm run preview', url: 'http://localhost:4321', reuseExistingServer: true },
});
