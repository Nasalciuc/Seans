import { defineConfig, devices } from '@playwright/test';

/**
 * Runs against a site that is already up: `pnpm start`. A run asks for almost 20 login codes and
 * one address gets 30 in ten minutes, so the next run has to wait that long.
 */
export default defineConfig({
  testDir: 'specs',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_URL ?? 'http://localhost:8080',
    locale: 'ro-RO',
    timezoneId: 'Europe/Chisinau',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...(process.env.E2E_CHANNEL && { channel: process.env.E2E_CHANNEL }),
  },
  projects: [
    { name: 'laptop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] }, testMatch: 'layout.spec.ts' },
  ],
});
