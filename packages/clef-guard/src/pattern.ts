const escape = (char: string) => char.replace(/[.+^${}()|[\]\\]/g, "\\$&")

const toRegExp = (pattern: string) =>
  new RegExp(`^${[...pattern].map((char) => (char === "*" ? ".*" : char === "?" ? "." : escape(char))).join("")}$`, "s")

/**
 * Whole-value wildcard match, mirroring OpenCode permission rules: `*` matches any run of
 * characters, `?` exactly one, and a pattern ending in ` *` also matches the bare command.
 */
export const matches = (pattern: string, value: string): boolean =>
  toRegExp(pattern).test(value) || (pattern.endsWith(" *") && pattern.slice(0, -2) === value)

export const allCovered = (patterns: ReadonlyArray<string>, resources: ReadonlyArray<string>): boolean =>
  resources.length > 0 && resources.every((resource) => patterns.some((pattern) => matches(pattern, resource)))
