import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 60000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: "http://127.0.0.1:3105", viewport: { width: 1440, height: 1000 },
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
    screenshot: "only-on-failure", trace: "retain-on-failure" },
  webServer: { command: "npm run dev -- --port 3105", url: "http://127.0.0.1:3105/dashboard",
    reuseExistingServer: !process.env.CI, timeout: 120000,
    // Demo/mock mode: no real wallet, backend or Supabase credentials are needed.
    env: { NEXT_PUBLIC_DEMO_MODE: "true" } },
});
