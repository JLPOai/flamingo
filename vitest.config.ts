import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  // Each test boots an in-process Postgres (WASM); running files in parallel can exhaust RAM on small machines.
  test: { include: ["tests/**/*.test.ts"], testTimeout: 30000, fileParallelism: false },
});
