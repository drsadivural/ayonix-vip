import { defineConfig } from "vitest/config";

export default defineConfig({
  // This is a Cloudflare Worker with no stylesheets. Without an inline value
  // here Vite searches parent directories for a PostCSS config, finds the web
  // console's postcss.config.js at the repo root, and fails trying to load
  // tailwindcss — which is not a dependency of this package and is absent
  // whenever the root node_modules has not been installed, as in CI.
  css: { postcss: {} },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});