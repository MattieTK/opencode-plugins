// Packs every workspace package whose version is not on npm yet: node scripts/pack-unpublished.mjs <directory>
import { execFileSync } from "node:child_process"
import { mkdirSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

const directory = resolve(process.argv[2])
mkdirSync(directory, { recursive: true })

for (const folder of readdirSync("packages")) {
  const { name, version, private: isPrivate } = JSON.parse(readFileSync(`packages/${folder}/package.json`, "utf8"))
  if (isPrivate) continue

  const response = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}/${version}`)
  // Anything but a clear answer must stop the release rather than guess
  if (!response.ok && response.status !== 404) throw new Error(`npm returned ${response.status} for ${name}`)

  console.log(`${name}@${version}: ${response.ok ? "already published" : "packing"}`)
  if (!response.ok) {
    execFileSync("pnpm", ["--filter", name, "pack", "--pack-destination", directory], { stdio: "inherit" })
  }
}
