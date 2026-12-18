import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests. Expects the backend on :8000 (seeded, dev login on) and
 * the frontend on :3000. In CI the workflow starts both before running this.
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  use: {
    baseURL: process.env.E2E_BASE_URL || "http://localhost:3000",
    trace: "retain-on-failure",
    // Optional: point at an existing Chromium instead of running "npx playwright install".
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  },
  projects: [{ name: "mobile", use: { ...devices["Pixel 7"] } }],
});
