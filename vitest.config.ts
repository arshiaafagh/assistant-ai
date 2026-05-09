import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts"],
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "."),
      // Next.js' `server-only` guard is meaningless in unit tests.
      "server-only": path.resolve(
        import.meta.dirname,
        "tests/shims/server-only.ts"
      ),
    },
  },
});
