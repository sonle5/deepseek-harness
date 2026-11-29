/**
 * Reject the upstream product name in shipped locale copy.
 *
 * The product is Nexus Superharness. Locale dictionaries and package display
 * metadata must not name it `DSH`, `DeepSeek Harness`, or `Harness`, so an
 * upstream sync cannot restore that name in the UI. Lowercase `dsh` stays
 * allowed because it is the CLI command, package prefix, and `engines.dsh`
 * key. DeepSeek as a model provider stays allowed, since only the product
 * name is rejected. {@link PRODUCT_NAME_ALLOWLIST} lists the exceptions.
 */

import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** Upstream product-name forms; matching is case-sensitive, and `\b` excludes `DSH_HOME` and `Superharness`. */
const UPSTREAM_NAME = /DeepSeek Harness|\bDSH\b|\bHarness\b/gu
const MINIMUM_LOCALE_SOURCES = 1000

/**
 * Locale directories that may keep an upstream product-name form, each with its reason.
 * An entry covers every file under its directory.
 */
export const PRODUCT_NAME_ALLOWLIST: readonly { readonly directory: string; readonly reason: string }[] = [
  { directory: 'packages/experimental/skill-badge/locale/', reason: 'the optional badge skill attributes upstream DeepSeek Harness; its badge reads "powered by dsh"' },
  { directory: 'packages/experimental/badge-skill-bundle/locale/', reason: 'the optional badge skill attributes upstream DeepSeek Harness; its badge reads "powered by dsh"' },
]

/** One upstream product-name occurrence. */
export interface ProductNameViolation {
  /** Repository-relative file. */
  file: string
  /** One-based line. */
  line: number
  /** Matched name form. */
  text: string
}

/**
 * Locale owners: `locale.ts`, `locales.ts`, `*-locales.ts`, `locale/` and `locales/` files under package sources,
 * package display metadata, the Desktop dictionary and the Windows installer resources.
 * @param root - repository or fixture root.
 * @returns repository-relative paths with `/` separators, sorted.
 */
export function localeSources(root: string): string[] {
  const exclude = ['**/node_modules/**', '**/lib/**', '**/tests/**', '**/*.spec.ts', '**/*.d.ts']
  return [
    ...globSync('packages/*/*/src/**/{locale,locales,*-locales}.ts', { cwd: root, exclude }),
    ...globSync('packages/*/*/src/**/{locale,locales}/**/*.{ts,json}', { cwd: root, exclude }),
    ...globSync('packages/*/*/locale/*.json', { cwd: root, exclude }),
    ...globSync('apps/desktop/src/locale.ts', { cwd: root }),
    ...globSync('apps/desktop/installer/locales/*.json', { cwd: root }),
  ].map(file => file.replaceAll('\\', '/')).sort()
}

/**
 * Find upstream product-name forms that the allowlist does not cover.
 * @param file - repository-relative path, used for allowlist lookup and diagnostics.
 * @param text - file contents.
 * @returns violations in source order.
 */
export function findProductNameViolations(file: string, text: string): ProductNameViolation[] {
  if (PRODUCT_NAME_ALLOWLIST.some(entry => file.startsWith(entry.directory))) return []
  return text.split('\n').flatMap((content, index) => [...content.matchAll(UPSTREAM_NAME)]
    .map(match => ({ file, line: index + 1, text: match[0] })))
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  const root = resolve(import.meta.dirname, '..')
  const files = localeSources(root)
  if (files.length < MINIMUM_LOCALE_SOURCES) {
    console.error(`verify-product-name: discovery narrowed to ${files.length} locale source(s); expected at least ${MINIMUM_LOCALE_SOURCES}.`)
    process.exit(1)
  }
  const violations = files.flatMap(file => findProductNameViolations(file, readFileSync(resolve(root, file), 'utf8')))
  if (violations.length > 0) {
    console.error(`verify-product-name: ${violations.length} upstream product name(s) in locale copy; name the product Nexus Superharness:`)
    for (const violation of violations) console.error(`  ${violation.file}:${violation.line}: ${violation.text}`)
    process.exit(1)
  }
  console.log(`verify-product-name: ${files.length} locale source(s) name the product Nexus Superharness.`)
}
