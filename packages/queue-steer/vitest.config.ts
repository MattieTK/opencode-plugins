import { defineConfig } from "vitest/config"

export default defineConfig({
  // tsconfig.json keeps JSX for OpenCode to compile, so compile it here for the tests.
  oxc: { jsx: { runtime: "automatic", importSource: "@opentui/solid" } },
})
