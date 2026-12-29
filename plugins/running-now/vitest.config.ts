import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { maxWorkers: 1, globalSetup: "@get-bb/plugin-sdk/testing/vitest-global-setup" },
});
