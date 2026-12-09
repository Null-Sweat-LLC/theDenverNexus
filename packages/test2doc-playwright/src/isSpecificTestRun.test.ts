import { describe, expect, it } from "vitest"
import { isSpecificTestRun } from "./utils.js"

const run = (...args: string[]) =>
  isSpecificTestRun(["node", "playwright", "test", ...args])

describe("isSpecificTestRun", () => {
  it.each([
    [["login.spec.ts"]],
    [["--headed", "login.spec.ts:12"]],
    [["--grep-invert", "@skip-docs", "login.spec.ts"]],
    [["--grep=@test2doc", "login"]],
    [["--project=chromium", "login"]],
    [["--workers=1", "login"]],
    [["-j", "1", "login"]],
    [["--last-failed"]],
    [["--only-changed"]],
    [["--only-changed", "main"]],
    [["--only-changed=main"]],
  ])("should be true for %j", (args) => {
    expect(run(...args)).toBe(true)
  })

  it.each([
    [[]],
    [["--headed", "-x"]],
    [["--grep", "@test2doc"]],
    [["--grep-invert", "@skip-docs"]],
    [["-g", "login"]],
    [["--project", "chromium", "firefox"]],
    [["--shard=1/2"]],
    [["--last-failed-file", "last-run.json"]],
    [["-c", "playwright.config.ts", "--workers", "1"]],
    [["--reporter=list", "--retries=2"]],
    [["-u"]],
    [["-u", "all", "--trace", "on"]],
    [["--", "--build-path=./out"]],
  ])("should be false for %j", (args) => {
    expect(run(...args)).toBe(false)
  })

  it("should be false when the command is not `playwright test`", () => {
    expect(isSpecificTestRun(["node", "vitest", "run"])).toBe(false)
  })
})
