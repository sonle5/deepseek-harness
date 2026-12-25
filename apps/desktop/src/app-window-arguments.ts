/** Facts the main process passes to the application preload as main-window command-line arguments. */
import type { DesktopBuild } from '@deepseek-ai/dsh-client-ui-settings-general/types'

const BUILD_PREFIX = '--dsh-desktop-build='
const UPDATE_CHANNELS = '--dsh-desktop-update-channels'

/** What the application preload exposes beyond its fixed bridges. */
export interface AppWindowFacts {
  /** Packaged build identity; development launches and older packages have none. */
  readonly build: DesktopBuild | undefined
  /** Whether this product updates, and so offers the update-channel choice. */
  readonly updateChannels: boolean
}

/**
 * Encode main-window facts for `webPreferences.additionalArguments`.
 * @param facts - Facts the main process knows before the window loads.
 * @returns Arguments that {@link readAppWindowArguments} decodes.
 */
export function appWindowArguments(facts: AppWindowFacts): string[] {
  return [
    ...facts.build === undefined ? [] : [`${BUILD_PREFIX}${facts.build.number}:${facts.build.commit}`],
    ...facts.updateChannels ? [UPDATE_CHANNELS] : [],
  ]
}

/**
 * Decode main-window facts from the preload's `process.argv`.
 * @param argv - Renderer process arguments.
 * @returns The facts {@link appWindowArguments} encoded.
 * @throws Error when the build argument is malformed, instead of displaying it.
 */
export function readAppWindowArguments(argv: readonly string[]): AppWindowFacts {
  const value = argv.find(argument => argument.startsWith(BUILD_PREFIX))?.slice(BUILD_PREFIX.length)
  const updateChannels = argv.includes(UPDATE_CHANNELS)
  if (value === undefined) return { build: undefined, updateChannels }
  const separator = value.indexOf(':')
  const number = value.slice(0, separator)
  const commit = value.slice(separator + 1)
  if (separator < 0 || !/^[1-9][0-9]*$/u.test(number) || !/^[0-9a-f]{7}(?:-dirty)?$/u.test(commit)) {
    throw /* plain-error: The main process encodes this argument; a malformed value is an application defect that must fail the preload. */ new Error('desktop preload: malformed build argument')
  }
  return { build: { number: Number(number), commit }, updateChannels }
}
