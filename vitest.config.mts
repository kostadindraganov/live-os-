import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: { alias: { "@": at("./src"), "server-only": at("./tests/unit/server-only.ts") } },
  test: { include: ["tests/unit/**/*.test.ts"], environment: "node" },
});
