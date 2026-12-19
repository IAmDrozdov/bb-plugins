import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: { maxWorkers: 1, globalSetup: "@get-bb/plugin-sdk/testing/vitest-global-setup" },
});
