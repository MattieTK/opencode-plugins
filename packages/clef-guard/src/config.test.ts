import { describe, expect, it } from "vitest"
import { parseConfig } from "./config.ts"

const env = { CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "token" }

describe("parseConfig", () => {
  it("applies defaults and reads credentials from the environment", () => {
    const result = parseConfig({}, env)
    expect(result).toEqual({
      ok: true,
      config: {
        credentials: { accountId: "acct", apiToken: "token" },
        model: "clef",
        timeoutMs: 5000,
        cacheSize: 500,
        defaultThresholds: { askThreshold: 0.4, denyThreshold: undefined },
        actions: {
          shell: { askThreshold: 0.4, denyThreshold: undefined },
          edit: { askThreshold: 0.4, denyThreshold: undefined },
          webfetch: { askThreshold: 0.4, denyThreshold: undefined },
          external_directory: { askThreshold: 0.4, denyThreshold: undefined },
        },
      },
    })
  })

  it("prefers options over environment credentials", () => {
    const result = parseConfig({ accountId: "a2", apiToken: "t2" }, env)
    expect(result.ok && result.config.credentials).toEqual({ accountId: "a2", apiToken: "t2" })
  })

  it("leaves credentials undefined when either value is missing", () => {
    const result = parseConfig({}, { CLOUDFLARE_ACCOUNT_ID: "acct" })
    expect(result.ok && result.config.credentials).toBeUndefined()
  })

  it("supports per-action overrides, disabling actions and adding new ones", () => {
    const result = parseConfig(
      {
        askThreshold: 0.4,
        denyThreshold: 0.9,
        actions: { edit: { askThreshold: 0.75 }, webfetch: false, shell: { denyThreshold: null }, skill: true },
      },
      env,
    )
    expect(result.ok && result.config.actions).toEqual({
      shell: { askThreshold: 0.4, denyThreshold: undefined },
      edit: { askThreshold: 0.75, denyThreshold: 0.9 },
      external_directory: { askThreshold: 0.4, denyThreshold: 0.9 },
      skill: { askThreshold: 0.4, denyThreshold: 0.9 },
    })
  })

  it("accepts an explicit list of actions", () => {
    const result = parseConfig({ actions: ["shell"] }, env)
    expect(result.ok && Object.keys(result.config.actions)).toEqual(["shell"])
  })

  it.each([
    [{ askThreshold: 1.5 }, "options.askThreshold must be a number between 0 and 1"],
    [{ askThreshold: 0.6, denyThreshold: 0.5 }, "options.denyThreshold must be greater than or equal to askThreshold"],
    [{ model: "gpt" }, 'model must be "clef" or "clef-flash"'],
    [{ timeoutMs: 0 }, "timeoutMs must be a positive integer"],
    [{ actions: "shell" }, "actions must be an array of action names or an object"],
    [{ actions: { edit: { askThreshold: -1 } } }, "actions.edit.askThreshold must be a number between 0 and 1"],
  ])("rejects invalid options %j", (options, error) => {
    expect(parseConfig(options, env)).toEqual({ ok: false, error })
  })
})
