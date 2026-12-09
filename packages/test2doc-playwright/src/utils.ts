import pixelmatch from "pixelmatch"
import { PNG } from "pngjs"

export const convertToKebabCase = (title: string) => {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/**
 * Share of pixels (0-1) that differ between two PNGs. Images of different
 * sizes, or that can't be read, count as entirely different (Infinity).
 */
export const changedPixelRatio = (a: Buffer, b: Buffer): number => {
  try {
    const pngA = PNG.sync.read(a)
    const pngB = PNG.sync.read(b)
    if (pngA.width !== pngB.width || pngA.height !== pngB.height) {
      return Number.POSITIVE_INFINITY
    }
    const changed = pixelmatch(
      pngA.data,
      pngB.data,
      undefined,
      pngA.width,
      pngA.height,
    )
    return changed / (pngA.width * pngA.height)
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/** `playwright test` flags that may take the next argument as their value. */
const valueFlags = new Set([
  "--add-reporter",
  "--browser",
  "-c",
  "--config",
  "--debug",
  "--global-timeout",
  "-g",
  "--grep",
  "-G",
  "--grep-invert",
  "--last-failed-file",
  "--max-failures",
  "--only-changed",
  "--output",
  "--project",
  "--repeat-each",
  "--reporter",
  "--retries",
  "--run-agents",
  "--shard",
  "--shuffle",
  "--test-list",
  "--test-list-invert",
  "--timeout",
  "--trace",
  "--tsconfig",
  "--ui-host",
  "--ui-port",
  "-u",
  "--update-snapshots",
  "--update-source-method",
  "-j",
  "--workers",
])

/**
 * Whether the `playwright test` command line asks for specific tests: by naming
 * test files, or with `--last-failed` or `--only-changed`.
 */
export function isSpecificTestRun(argv: string[]): boolean {
  const command = argv.indexOf("test", 2)
  if (command === -1) return false

  const args = argv.slice(command + 1)
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === "--") break
    // Anything that isn't a flag or a flag's value is a test file
    if (!arg.startsWith("-")) return true
    if (/^--(last-failed|only-changed)(=|$)/.test(arg)) return true

    // A value can be attached to the flag, as in `--flag=value` or `-gvalue`
    const isAttached = arg.startsWith("--") ? arg.includes("=") : arg.length > 2
    if (isAttached || !valueFlags.has(arg)) continue

    // `--project` takes every argument up to the next flag
    while (args[i + 1]?.startsWith("-") === false) {
      i++
      if (arg !== "--project") break
    }
  }
  return false
}
