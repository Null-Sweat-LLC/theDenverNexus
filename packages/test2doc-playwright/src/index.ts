import crypto from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { basename, join } from "node:path"
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
  TestStep,
} from "@playwright/test/reporter"
import type {
  DocusaurusCategoryMetadata,
  DocusaurusHeaderConfig,
  DocusaurusHeaderValue,
  metadataType,
} from "./DocMeta.js"
import { activateTest2Doc } from "./DocMeta.js"
import {
  changedPixelRatio,
  convertToKebabCase,
  isSpecificTestRun,
} from "./utils.js"

interface DocNode {
  title: string
  children: DocNode[]
  tests?: DocTest[]
}

interface DocScreenshot {
  name: string // name of the screenshot file
  buffer: Buffer // buffer of the screenshot image
}

interface DocTest {
  title: string
  steps: Array<{
    title?: string
    screenshot?: DocScreenshot
    markdown?: string
  }>
}

interface Test2DocReporterOptions {
  outputDir?: string
  /** Keep the screenshot already on disk when the share of changed pixels is at or below this ratio (0-1). */
  maxDiffPixelRatio?: number | undefined
}

type ExtractDocMetadataPage = [string, DocusaurusHeaderConfig, "page"]

type ExtractDocMetadataCategory = [
  string,
  DocusaurusCategoryMetadata,
  "category",
]

type ExtractedDocMetadataUnspecified = [
  string,
  Record<string, unknown>,
  undefined,
]

type ExtractedDocMetadata =
  | ExtractDocMetadataPage
  | ExtractDocMetadataCategory
  | ExtractedDocMetadataUnspecified

// TODO: remove this later, here right now as a hacky solution for testing
activateTest2Doc()

/**
 * Test2DocReporter is a Playwright reporter that generates documentation
 * for tests in markdown and consumed by Docusaurus.
 */
class Test2DocReporter implements Reporter {
  private docs: DocNode[] = []
  private docMap: Map<string, DocTest | DocNode> = new Map()
  private outputDir: string
  private maxDiffPixelRatio: number | undefined
  private screenshotMoveQueue: DocScreenshot[] = []
  private seenScreenshot = new Set<string>()
  private seenMarkdown = new Set<string>()
  private totalTests = 0
  private completedTests = 0
  private isSpecificTestRun = false
  private testResults: ("P" | "F" | "S" | ".")[] = []

  constructor(
    options: Test2DocReporterOptions = {
      outputDir: "./docs",
    },
  ) {
    this.outputDir = options.outputDir || "./docs"
    this.maxDiffPixelRatio = options.maxDiffPixelRatio
  }

  onBegin(config: FullConfig, suite: Suite) {
    // `config.argv` is missing in older versions of Playwright
    this.isSpecificTestRun = isSpecificTestRun(config.argv ?? process.argv)
    this.docs = []
    this.docMap.clear()
    let setupTestsCount = 0
    this.docs = suite.suites.flatMap(
      (project) =>
        project.suites.flatMap(({ suites, tests, title }) => {
          // If this is a setup file, we'll only count it for progress but will not generate docs
          if (/\.setup\.[jt]s$/.test(title)) {
            const countSuiteTests = (acc: number, suite: Suite): number =>
              suite.suites.reduce(countSuiteTests, acc + suite.tests.length)

            setupTestsCount += suites.reduce(countSuiteTests, tests.length)
            return []
          }

          return [
            ...suites.map((s) => this.buildDocTree(s)),
            ...(tests.length > 0 ? [this.buildTestDocTree(title, tests)] : []),
          ]
        }) || [],
    )
    this.testResults = new Array(this.totalTests + setupTestsCount).fill(".")

    writeLine(
      `Starting documentation generation for ${this.totalTests} tests...`,
    )
    writeLine(`Found ${this.docs.length} documentation sections\n`)
    this.updateProgressBar()
  }

  private buildTestDocTree(filename: string, tests: TestCase[]): DocNode {
    const title =
      filename.match(/^(.*?)\.(test|spec)\.(ts|js)$/)?.[1] ?? filename
    const docNode: DocNode = {
      title,
      children: [],
      tests: this.buildDocTests(tests),
    }

    return docNode
  }

  private buildDocTests(tests: TestCase[]): DocTest[] {
    return tests.map((test) => {
      ++this.totalTests
      const testDoc: DocTest = {
        title: test.title,
        steps: [],
      }
      this.docMap.set(test.id, testDoc)
      return testDoc
    })
  }

  private buildDocTree(suite: Suite) {
    const docNode: DocNode = {
      title: suite.title,
      children: [],
    }

    for (const child of suite.suites) {
      const childDocNode = this.buildDocTree(child)
      this.docMap.set(child.title, childDocNode)
      docNode.children.push(childDocNode)
    }

    if (suite.tests.length > 0) {
      docNode.tests = this.buildDocTests(suite.tests)
    }

    return docNode
  }

  onStepBegin(test: TestCase, _result: TestResult, step: TestStep): void {
    const docSection = this.docMap.get(test.id)
    if (
      docSection &&
      step.category === "test.step" &&
      "steps" in docSection &&
      !step.title.startsWith("[nodoc]")
    ) {
      docSection.steps.push({ title: step.title })
    }
  }

  onStepEnd(test: TestCase, result: TestResult, step: TestStep): void {
    const now = Date.now()
    const docSection = this.docMap.get(test.id)
    if (docSection && step.category === "test.step" && "steps" in docSection) {
      for (const attachment of result.attachments) {
        if (!attachment?.body) continue

        const screenshotMatch = attachment.name.match(/test2doc-(\d+)-\d+\.png/)
        const markdownMatch = attachment.name.match(
          /test2doc-markdown-(\d+)-\d+\.md/,
        )

        if (screenshotMatch) {
          const screenshotTime = +(screenshotMatch[1] ?? 0)
          if (
            screenshotTime <= now &&
            !this.seenScreenshot.has(attachment.name)
          ) {
            this.seenScreenshot.add(attachment.name)
            docSection.steps.push({
              screenshot: { name: attachment.name, buffer: attachment.body },
            })
          }
        } else if (markdownMatch) {
          const markdownTime = +(markdownMatch[1] ?? 0)
          if (markdownTime <= now && !this.seenMarkdown.has(attachment.name)) {
            this.seenMarkdown.add(attachment.name)
            docSection.steps.push({ markdown: attachment.body.toString() })
          }
        }
      }
    }
  }

  onTestEnd(test: TestCase, result: TestResult) {
    if (result.status === "passed") {
      this.testResults[this.completedTests] = "P"
    } else if (result.status === "failed" || result.status === "timedOut") {
      this.testResults[this.completedTests] = "F"
      this.updateProgressBar()
      writeLine(
        `\n\nDocumentation generation aborted due to test failure: ${test.title}`,
      )

      for (const error of result.errors) {
        if (error.stack) {
          writeLine(error.stack)
        } else if (error.message) {
          writeLine(error.message)
        } else if (error.value) {
          writeLine(error.value)
        }
      }

      for (const line of result.stderr) {
        writeLine(typeof line === "string" ? line : line.toString())
      }

      if (!process.env.IGNORE_TEST_FAILURES) {
        process.exit(1)
      }
    } else if (result.status === "skipped") {
      this.testResults[this.completedTests] = "S"
    }

    this.completedTests++
    this.updateProgressBar()
  }

  private updateProgressBar() {
    // Move cursor to beginning of line and clear it
    process.stdout.write("\r\x1b[K")

    const total = this.testResults.length
    const percentage = Math.round((this.completedTests / total) * 100)
    const suffix = ` ${this.completedTests}/${total} (${percentage}%)`

    // Leave room for the brackets and the trailing "n/n (pct%)" text
    const terminalWidth = process.stdout.columns || 80
    const maxBarWidth = Math.max(1, terminalWidth - suffix.length - 2)
    const barWidth = Math.min(total, maxBarWidth)

    const bar =
      barWidth >= total
        ? this.testResults.join("")
        : this.scaleProgressBar(barWidth)

    process.stdout.write(`[${bar}]${suffix}`)
  }

  private scaleProgressBar(barWidth: number): string {
    const total = this.testResults.length
    // Worse statuses take priority when multiple tests are collapsed into one slot
    const rank: Record<"." | "S" | "P" | "F", number> = {
      ".": 0,
      S: 1,
      P: 2,
      F: 3,
    }

    let bar = ""
    for (let slot = 0; slot < barWidth; slot++) {
      const start = Math.floor((slot * total) / barWidth)
      const end = Math.floor(((slot + 1) * total) / barWidth)

      let worst: "." | "S" | "P" | "F" = "."
      for (let i = start; i < end; i++) {
        const result = this.testResults[i]
        if (result !== undefined && rank[result] > rank[worst]) {
          worst = result
        }
      }
      bar += worst
    }

    return bar
  }

  onEnd(result: FullResult) {
    writeLine("\n")

    // An unfinished run only has part of the docs, so writing them would
    // delete the rest. This covers Ctrl+C, the global timeout, and errors
    // outside of a test, such as a spec file that fails to load.
    const isIgnoredFailure =
      result.status === "failed" && !!process.env.IGNORE_TEST_FAILURES
    if (result.status !== "passed" && !isIgnoredFailure) {
      writeLine(
        `Documentation generation skipped because the test run was ${result.status}. Existing docs were left untouched.`,
      )
      return
    }

    // `--list` calls the reporter and passes without running any tests
    if (this.completedTests === 0) {
      writeLine(
        "Documentation generation skipped because no tests ran. Existing docs were left untouched.",
      )
      return
    }

    // Cleanup would delete the docs of every test that was not asked for
    if (this.isSpecificTestRun) {
      writeLine(
        "Only specific tests were run, so cleanup was skipped. Only their docs will be overwritten.",
      )
    } else {
      writeLine("Cleaning up old generated files...")
      this.cleanupTest2DocFiles(this.outputDir)
    }

    writeLine("Generating documentation files...")
    this.docs.forEach((doc) => {
      this.buildDocFiles(doc)
    })
    writeLine("Documentation generation completed.")
    writeLine(`Output directory: ${this.outputDir}`)
    writeLine(`Processed ${this.seenScreenshot.size} screenshots`)
  }

  private buildDocFiles(doc: DocNode, outputDir: string = this.outputDir) {
    const [title, metadata, metaType] = this.extractDocMetadata(doc.title)

    if (metaType === "page") {
      const markdownHeader = this.generateHeader(metadata)
      const markdown =
        markdownHeader + this.generateMarkdown({ ...doc, title }, 1)
      const filePath = `${outputDir}/test2doc-${convertToKebabCase(title)}.mdx`
      writeFileSync(filePath, markdown)
      this.generateScreenshots(outputDir)
    } else if (metaType === "category") {
      const filePath = `${outputDir}/test2doc-${convertToKebabCase(title)}`
      mkdirSync(filePath, { recursive: true })

      writeFileSync(
        `${filePath}/_category_.json`,
        JSON.stringify(metadata, null, 2),
      )
      doc.children.forEach((child) => {
        this.buildDocFiles(child, filePath)
      })
      this.generateScreenshots(filePath)
    } else {
      const markdown = this.generateMarkdown(doc, 1)
      const filePath = `${outputDir}/test2doc-${convertToKebabCase(doc.title)}.mdx`
      writeFileSync(filePath, markdown)
      this.generateScreenshots(outputDir)
    }
  }

  private generateHashedScreenshotFilename(image: Buffer): string {
    return `test2doc-${crypto.createHash("sha256").update(image).digest("hex").slice(0, 12)}.png`
  }

  private getScreenshotFilename(screenshot: DocScreenshot): string {
    const { filename } = this.parseScreenshotMetadata(screenshot.name)
    // basename keeps a custom name from writing outside the output directory
    return filename
      ? basename(filename)
      : this.generateHashedScreenshotFilename(screenshot.buffer)
  }

  private generateScreenshots(output: string) {
    this.screenshotMoveQueue.forEach((screenshot) => {
      const filename = this.getScreenshotFilename(screenshot)
      const dest = `${output}/${filename}`
      // Close enough: keep the committed file so the docs don't churn
      if (this.shouldKeepExistingScreenshot(dest, screenshot.buffer)) return
      writeFileSync(dest, screenshot.buffer)
    })
    this.screenshotMoveQueue = []
  }

  private shouldKeepExistingScreenshot(dest: string, next: Buffer): boolean {
    return (
      this.maxDiffPixelRatio !== undefined &&
      existsSync(dest) &&
      changedPixelRatio(readFileSync(dest), next) <= this.maxDiffPixelRatio
    )
  }

  private cleanupTest2DocFiles(output: string) {
    for (const file of readdirSync(output)) {
      const filePath = join(output, file)
      const stat = statSync(filePath)
      if (stat.isDirectory()) {
        this.cleanupTest2DocFiles(filePath)
        const filesInDir = readdirSync(filePath)
        if (filesInDir.length === 0) {
          rmdirSync(filePath)
        } else if (
          filesInDir.length === 1 &&
          filesInDir.at(0) === "_category_.json"
        ) {
          rmSync(filePath, { recursive: true, force: true })
        }
      } else if (stat.isFile() && file.startsWith("test2doc-")) {
        unlinkSync(filePath)
      }
    }
  }

  private extractDocMetadata(docTitle: string): ExtractedDocMetadata {
    const [_ignore, title, metaType, metadataJson] =
      docTitle.match(/^(.*?)\[test2doc_(.+)\]:(.+)$/) ?? []

    return [
      title ?? docTitle,
      metadataJson ? JSON.parse(metadataJson) : {},
      metaType as metadataType,
    ]
  }

  private generateHeader(metadata: DocusaurusHeaderConfig): string {
    return `---\n${renderFrontMatter(metadata, 0)}---\n\n`
  }

  private generateTitle(title: string, depth: number): string {
    return `${"#".repeat(depth)} ${title}\n\n`
  }

  private parseScreenshotMetadata(screenshotName: string): {
    caption?: string
    figure?: boolean
    filename?: string
  } {
    // Check for JSON metadata format: filename.png[test2doc_screenshot]:{"figure":true,"caption":"text"}
    const jsonMatch = screenshotName.match(/\[test2doc_screenshot\]:(.+)$/)
    if (jsonMatch?.[1]) {
      try {
        return JSON.parse(jsonMatch[1])
      } catch {
        // If JSON parsing fails, fall through to legacy format
      }
    }

    // Legacy format: filename.png:altText
    const [, caption] = screenshotName.split(":") ?? []
    return caption ? { caption } : {}
  }

  private generateMarkdown(docNode: DocNode, depth: number): string {
    let markdown = this.generateTitle(docNode.title, depth)

    if (docNode.tests) {
      for (const test of docNode.tests) {
        markdown += this.generateTitle(test.title, depth + 1)
        if (test.steps.length > 0) {
          for (const step of test.steps) {
            if (step.title) {
              markdown += `${step.title}\n`
            }
            if (step.markdown) {
              markdown += `\n${step.markdown.trim()}\n\n`
            }
            if (step.screenshot) {
              this.screenshotMoveQueue.push(step.screenshot)
              const transformedFilename = this.getScreenshotFilename(
                step.screenshot,
              )

              // Parse screenshot metadata (supports both legacy :altText and new JSON format)
              const { caption, figure } = this.parseScreenshotMetadata(
                step.screenshot.name,
              )

              if (figure) {
                // Generate figure/figcaption format
                const altText = caption ?? "screenshot"
                markdown += `<figure>

![${altText}](./${transformedFilename})${
                  caption
                    ? `
<figcaption>${caption}</figcaption>`
                    : ""
                }
</figure>
`
              } else {
                // Generate standard markdown image
                markdown += `![${caption ?? "screenshot"}](./${transformedFilename})\n`
              }
            }
          }
          markdown += "\n"
        }
      }
    }

    if (docNode.children.length > 0) {
      for (const child of docNode.children) {
        markdown += this.generateMarkdown(child, depth + 1)
      }
    }

    return markdown
  }
}

/**
 * Writes front matter as YAML: nested objects become indented blocks, arrays
 * become `- item` lines, strings are quoted, and `null` is written literally.
 */
function renderFrontMatter(
  entries: Record<string, DocusaurusHeaderValue | undefined>,
  depth: number,
): string {
  const indent = "  ".repeat(depth)
  let yaml = ""
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      yaml += `${indent}${key}:\n`
      for (const item of value) {
        // JSON is valid YAML, so nested arrays/objects inside a list stay inline
        yaml += `${indent}  - ${renderScalar(item)}\n`
      }
    } else if (typeof value === "object" && value !== null) {
      yaml += `${indent}${key}:\n${renderFrontMatter(value, depth + 1)}`
    } else {
      yaml += `${indent}${key}: ${renderScalar(value)}\n`
    }
  }
  return yaml
}

/**
 * Strings and inline objects go through JSON.stringify (valid YAML) so
 * characters like `:` or `#` can't break the front matter. Numbers, booleans
 * and null stay bare so YAML keeps their types.
 */
function renderScalar(value: unknown): string {
  return typeof value === "string" ||
    (typeof value === "object" && value !== null)
    ? JSON.stringify(value)
    : String(value)
}

function writeLine(line: string) {
  // eslint-disable-next-line no-restricted-properties
  process.stdout.write(`${line}\n`)
}

export default Test2DocReporter
