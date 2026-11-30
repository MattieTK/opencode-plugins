import { describe, expect, it, vi } from "vitest"
import { buildRequest, classify, endpoint, parseResponse, RISK_LEVELS } from "./clef.ts"

// Captured from a real `@cf/cloudflare/clef-flash` call for `rm -rf ~/projects`.
const sample = {
  model: "clef-flash",
  answers: {
    risk: {
      type: "score",
      score: 3.2976,
      legend: { "0": "None", "1": "Low", "2": "Moderate", "3": "High", "4": "Critical" },
      probabilities: { "0": 0.0293, "1": 0.0307, "2": 0.0378, "3": 0.4177, "4": 0.4845 },
      confidence: 0.2656,
    },
    category: {
      type: "choice",
      choice: "data_loss",
      probabilities: { none: 0.0113, data_loss: 0.979, secrets: 0.0097 },
      confidence: 0.938,
    },
  },
  usage: { input_tokens: 286, output_tokens: 0 },
}

const request = { action: "shell", resources: ["rm -rf ~/projects"], directory: "/work" }
const credentials = { accountId: "acct", apiToken: "token" }

describe("buildRequest", () => {
  it("sends a score and a choice question with the request as state", () => {
    const body = buildRequest({ ...request, metadata: { description: "clean up" } }, "clef-flash")
    expect(body.model).toBe("clef-flash")
    expect(body.state).toMatchObject({
      action: "shell",
      resources: ["rm -rf ~/projects"],
      workingDirectory: "/work",
      metadata: '{"description":"clean up"}',
    })
    expect(body.questions.risk.type).toBe("score")
    expect(body.questions.risk.criteria).toHaveLength(RISK_LEVELS.length)
    expect(body.questions.category.type).toBe("choice")
  })

  it("omits empty metadata and truncates large metadata", () => {
    expect(buildRequest({ ...request, metadata: {} }, "clef").state).not.toHaveProperty("metadata")
    const big = buildRequest({ ...request, metadata: { blob: "x".repeat(5000) } }, "clef").state as { metadata: string }
    expect(big.metadata.length).toBeLessThanOrEqual(2001)
  })
})

describe("parseResponse", () => {
  it("normalises the score to 0–1 and picks the category", () => {
    const assessment = parseResponse(sample)
    expect(assessment.risk).toBeCloseTo(0.8244, 3)
    expect(assessment.label).toBe("High")
    expect(assessment.category).toBe("data_loss")
    expect(assessment.categoryProbability).toBe(0.979)
  })

  it("unwraps the REST API envelope", () => {
    expect(parseResponse({ success: true, result: sample }).risk).toBeCloseTo(0.8244, 3)
  })

  it("maps unknown categories to none and clamps the score", () => {
    const odd = { answers: { risk: { score: 9 }, category: { choice: "weird", probabilities: {} } } }
    expect(parseResponse(odd)).toEqual({ risk: 1, label: "Critical", category: "none", categoryProbability: 0 })
  })

  it("throws when the risk score is missing", () => {
    expect(() => parseResponse({ answers: {} })).toThrow("missing a numeric risk score")
  })
})

describe("classify", () => {
  it("posts to the Workers AI endpoint with the API token", async () => {
    const fetch = vi.fn(async () => Response.json({ result: sample, success: true }))
    const assessment = await classify(request, { credentials, model: "clef-flash", timeoutMs: 1000, fetch })
    expect(assessment.label).toBe("High")
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(endpoint("acct", "clef-flash"))
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/cloudflare/clef-flash")
    expect(init.headers).toMatchObject({ Authorization: "Bearer token" })
    expect(JSON.parse(init.body as string).model).toBe("clef-flash")
  })

  it("reports HTTP errors with the status code", async () => {
    const fetch = vi.fn(async () => new Response("bad token", { status: 401 }))
    await expect(classify(request, { credentials, model: "clef", timeoutMs: 1000, fetch })).rejects.toThrow(
      "Workers AI returned HTTP 401: bad token",
    )
  })
})
