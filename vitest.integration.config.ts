import { defineConfig } from "vitest/config";

// The integration tests run against the development stack: the real
// database, sign-in and API (scripts/dev-stack/stack.sh up). They are not
// part of `npm test`, which needs no Docker.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/integration/**/*.itest.ts"],
    globalSetup: ["tests/integration/global-setup.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
