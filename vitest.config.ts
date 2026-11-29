import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Uniquement les sources : sans ça, les copies compilées dans dist/ seraient exécutées aussi.
    include: ["src/**/*.test.ts"],
  },
});
