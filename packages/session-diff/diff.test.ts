import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parsePatch } from "diff"
import {
  clampIndex,
  extractSideFromPatch,
  formatDisplayPath,
  isLocationSwitchError,
  pairRenamedFiles,
  renamePairKey,
  selectSessionTurnRange,
  sortFiles,
  splitPatchIntoChangeHunks,
  splitPath,
  summariseFiles,
} from "./diff.ts"

describe("selectSessionTurnRange", () => {
  it("picks oldest to newest user message when no location switch occurred", () => {
    const range = selectSessionTurnRange([
      { id: "msg_3", type: "user", time: { created: 300 } },
      { id: "msg_1", type: "user", time: { created: 100 } },
      { id: "msg_2", type: "assistant", time: { created: 200 } },
    ])
    assert.deepEqual(range, { to: "msg_3", fromCandidates: ["msg_1", "msg_3"] })
  })

  it("ignores user messages before the latest location-switched event", () => {
    const range = selectSessionTurnRange([
      { id: "msg_1", type: "user", time: { created: 100 } },
      { id: "msg_2", type: "location-switched", time: { created: 200 } },
      { id: "msg_3", type: "user", time: { created: 300 } },
      { id: "msg_4", type: "user", time: { created: 400 } },
    ])
    assert.deepEqual(range, { to: "msg_4", fromCandidates: ["msg_3", "msg_4"] })
  })

  it("returns undefined when no user messages follow a location switch", () => {
    const range = selectSessionTurnRange([
      { id: "msg_1", type: "user", time: { created: 100 } },
      { id: "msg_2", type: "location-switched", time: { created: 200 } },
    ])
    assert.equal(range, undefined)
  })
})

describe("splitPatchIntoChangeHunks", () => {
  const fullFilePatch = [
    "diff --git a/src/app.ts b/src/app.ts",
    "index 1111111..2222222 100644",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,12 +1,13 @@",
    " line 1",
    " line 2",
    " line 3",
    "-old 4",
    "+new 4a",
    "+new 4b",
    " line 5",
    " line 6",
    " line 7",
    " line 8",
    " line 9",
    " line 10",
    " line 11",
    "-old 12",
    "+new 12",
  ].join("\n")

  it("splits a full-file patch into leading context plus one hunk per change block", () => {
    const prepared = splitPatchIntoChangeHunks(fullFilePatch)
    assert.equal(prepared.hasContent, true)
    assert.deepEqual(prepared.changeHunkIndices, [1, 2])
    assert.deepEqual(prepared.changes, [
      { index: 0, hunkIndex: 1, oldStart: 4, newStart: 4, additions: 2, deletions: 1 },
      { index: 1, hunkIndex: 2, oldStart: 12, newStart: 13, additions: 1, deletions: 1 },
    ])

    // Verify OpenTUI's underlying `diff` parser accepts the rewritten patch cleanly.
    const parsed = parsePatch(prepared.patch)
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0].hunks.length, 3)
    assert.equal(parsed[0].hunks[0].oldStart, 1)
    assert.equal(parsed[0].hunks[0].oldLines, 3)
    assert.equal(parsed[0].hunks[1].oldStart, 4)
    assert.equal(parsed[0].hunks[1].newStart, 4)
    assert.equal(parsed[0].hunks[2].oldStart, 12)
    assert.equal(parsed[0].hunks[2].newStart, 13)
  })

  it("builds trimmed context hunks when contextLines is specified", () => {
    const prepared = splitPatchIntoChangeHunks(fullFilePatch, { contextLines: 2 })
    assert.equal(prepared.hasContent, true)
    assert.deepEqual(prepared.changeHunkIndices, [0, 1])
    assert.equal(prepared.changes.length, 2)

    const parsed = parsePatch(prepared.patch)
    assert.equal(parsed[0].hunks.length, 2)
    assert.equal(parsed[0].hunks[0].oldStart, 2)
    assert.equal(parsed[0].hunks[1].oldStart, 10)
  })

  it("handles newly added files with zero old lines", () => {
    const addedPatch = [
      "diff --git a/new.ts b/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/new.ts",
      "@@ -0,0 +1,2 @@",
      "+export const a = 1",
      "+export const b = 2",
    ].join("\n")

    const prepared = splitPatchIntoChangeHunks(addedPatch)
    assert.equal(prepared.hasContent, true)
    assert.deepEqual(prepared.changeHunkIndices, [0])
    assert.deepEqual(prepared.changes, [
      { index: 0, hunkIndex: 0, oldStart: 0, newStart: 1, additions: 2, deletions: 0 },
    ])

    const parsed = parsePatch(prepared.patch)
    assert.equal(parsed[0].hunks.length, 1)
    assert.equal(parsed[0].hunks[0].oldLines, 0)
    assert.equal(parsed[0].hunks[0].newLines, 2)
  })

  it("handles deleted files and no-newline markers", () => {
    const deletedPatch = [
      "diff --git a/old.ts b/old.ts",
      "deleted file mode 100644",
      "--- a/old.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-line 1",
      "-line 2",
      "\\ No newline at end of file",
    ].join("\n")

    const prepared = splitPatchIntoChangeHunks(deletedPatch)
    assert.equal(prepared.hasContent, true)
    assert.deepEqual(prepared.changeHunkIndices, [0])
    assert.equal(prepared.changes[0].deletions, 2)
    assert.equal(prepared.changes[0].oldStart, 1)

    const parsed = parsePatch(prepared.patch)
    assert.equal(parsed[0].hunks.length, 1)
    assert.equal(parsed[0].hunks[0].oldLines, 2)
    assert.equal(parsed[0].hunks[0].newLines, 0)
  })

  it("handles pure insertions at EOF", () => {
    const eofPatch = ["--- a/eof.ts", "+++ b/eof.ts", "@@ -1,2 +1,4 @@", " a", " b", "+c", "+d"].join("\n")

    const prepared = splitPatchIntoChangeHunks(eofPatch)
    assert.deepEqual(prepared.changeHunkIndices, [1])
    const parsed = parsePatch(prepared.patch)
    assert.equal(parsed[0].hunks.length, 2)
    assert.equal(parsed[0].hunks[1].oldLines, 0)
    assert.equal(parsed[0].hunks[1].newLines, 2)
  })

  it("returns hasContent=false for empty or binary patches", () => {
    assert.equal(splitPatchIntoChangeHunks("").hasContent, false)
    assert.equal(splitPatchIntoChangeHunks("Binary files a/img.png and b/img.png differ\n").hasContent, false)
  })
})

describe("helpers", () => {
  it("splits paths into directory and filename", () => {
    assert.deepEqual(splitPath("src/a/b.ts"), { dir: "src/a/", name: "b.ts" })
    assert.deepEqual(splitPath("README.md"), { dir: "", name: "README.md" })
  })

  it("sorts and summarises file diffs", () => {
    const files = sortFiles([
      { file: "b.ts", patch: "", additions: 3, deletions: 1, status: "modified" },
      { file: "a.ts", patch: "", additions: 5, deletions: 0, status: "added" },
    ])
    assert.deepEqual(
      files.map((f) => f.file),
      ["a.ts", "b.ts"],
    )
    assert.deepEqual(summariseFiles(files), { files: 2, additions: 8, deletions: 1 })
  })

  it("clamps indices and detects location switch errors", () => {
    assert.equal(clampIndex(-2, 5), 0)
    assert.equal(clampIndex(9, 5), 4)
    assert.equal(clampIndex(2, 0), 0)
    assert.equal(isLocationSwitchError(new Error("Turn range spans a location change")), true)
    assert.equal(isLocationSwitchError(new Error("Network error")), false)
  })

  it("formats display paths for renamed and regular files", () => {
    assert.deepEqual(
      formatDisplayPath({
        file: "src/docs/new-commands.mdx",
        previousFile: "src/docs/old-commands.mdx",
      }),
      { dir: "src/docs/", name: "old-commands.mdx → new-commands.mdx" },
    )
    assert.deepEqual(
      formatDisplayPath({
        file: "src/new/app.ts",
        previousFile: "src/old/app.ts",
      }),
      { dir: "", name: "src/old/app.ts → src/new/app.ts" },
    )
  })
})

describe("pairRenamedFiles", () => {
  const deletedPatch = [
    "diff --git a/docs/old-commands.mdx b/docs/old-commands.mdx",
    "deleted file mode 100644",
    "--- a/docs/old-commands.mdx",
    "+++ /dev/null",
    "@@ -1,6 +0,0 @@",
    "-title: Old commands",
    "-line 2",
    "-line 3",
    "-line 4",
    "-line 5",
    "-line 6",
  ].join("\n")

  const addedPatch = [
    "diff --git a/docs/new-commands.mdx b/docs/new-commands.mdx",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/docs/new-commands.mdx",
    "@@ -0,0 +1,8 @@",
    "+title: New commands",
    "+line 2",
    "+line 3",
    "+line 4",
    "+line 5",
    "+line 6",
    "+line 7",
    "+line 8",
  ].join("\n")

  const unrelatedAddedPatch = [
    "--- /dev/null",
    "+++ b/src/totally-new.ts",
    "@@ -0,0 +1,4 @@",
    "+export const alpha = 1",
    "+export const beta = 2",
    "+export const gamma = 3",
    "+export const delta = 4",
  ].join("\n")

  it("extracts old and new file contents from single-sided patches", () => {
    assert.equal(
      extractSideFromPatch(deletedPatch, "old"),
      "title: Old commands\nline 2\nline 3\nline 4\nline 5\nline 6\n",
    )
    assert.equal(
      extractSideFromPatch(addedPatch, "new"),
      "title: New commands\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n",
    )
  })

  it("auto-pairs similar deleted and added files into a combined rename diff", () => {
    const paired = pairRenamedFiles([
      { file: "docs/old-commands.mdx", patch: deletedPatch, additions: 0, deletions: 6, status: "deleted" },
      { file: "docs/new-commands.mdx", patch: addedPatch, additions: 8, deletions: 0, status: "added" },
      { file: "src/totally-new.ts", patch: unrelatedAddedPatch, additions: 4, deletions: 0, status: "added" },
    ])

    assert.equal(paired.length, 2)
    const renamed = paired.find((f) => f.status === "renamed")
    assert.ok(renamed)
    assert.equal(renamed.previousFile, "docs/old-commands.mdx")
    assert.equal(renamed.file, "docs/new-commands.mdx")
    assert.equal(renamed.additions, 3)
    assert.equal(renamed.deletions, 1)

    const prepared = splitPatchIntoChangeHunks(renamed.patch)
    assert.equal(prepared.changes.length, 2)
    assert.equal(parsePatch(prepared.patch)[0].hunks.length, 2)
  })

  it("respects explicit unpair and manual pair overrides", () => {
    const files = [
      { file: "docs/old-commands.mdx", patch: deletedPatch, additions: 0, deletions: 6, status: "deleted" as const },
      { file: "docs/new-commands.mdx", patch: addedPatch, additions: 8, deletions: 0, status: "added" as const },
      { file: "src/totally-new.ts", patch: unrelatedAddedPatch, additions: 4, deletions: 0, status: "added" as const },
    ]

    const unpaired = pairRenamedFiles(files, {
      pairs: {},
      unpaired: [renamePairKey("docs/old-commands.mdx", "docs/new-commands.mdx")],
    })
    assert.equal(unpaired.length, 3)
    assert.equal(
      unpaired.some((f) => f.status === "renamed"),
      false,
    )

    const manual = pairRenamedFiles(files, {
      pairs: { "src/totally-new.ts": "docs/old-commands.mdx" },
      unpaired: [],
    })
    const renamed = manual.find((f) => f.status === "renamed")
    assert.ok(renamed)
    assert.equal(renamed.file, "src/totally-new.ts")
    assert.equal(renamed.previousFile, "docs/old-commands.mdx")
    assert.equal(renamed.manualPair, true)
  })
})
