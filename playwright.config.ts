import { defineConfig } from '@playwright/test';

/** Проверки готовой сборки в браузере: npm run build && npm run test:e2e */
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'out/e2e',
  // на сервере GitHub распознавание в несколько раз медленнее
  timeout: process.env.CI ? 400_000 : 120_000,
  retries: process.env.CI ? 1 : 0,
  expect: { timeout: 10_000 },
  // распознавание занимает все ядра — больше двух вкладок сразу только мешают друг другу
  workers: process.env.CI ? 1 : 2,
  fullyParallel: true,
  reporter: 'list',
  use: { baseURL: 'http://localhost:5183', actionTimeout: 10_000,
    // цветное сглаживание шрифта (ClearType) обработка фото принимает за цветную печать; на бумаге его нет
    launchOptions: { args: ['--disable-lcd-text'] },
    viewport: { width: 1280, height: 850 },
    permissions: ['clipboard-read', 'clipboard-write'] },
  webServer: { command: 'npm run preview -- --port 5183 --strictPort', url: 'http://localhost:5183', reuseExistingServer: false },
});
