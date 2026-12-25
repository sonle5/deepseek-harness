/** Required deployment-selected metadata for mandatory-update policy requests. */
export interface DesktopPolicyEnvironment {
  origin: string
  allowedPageOrigins: string[]
  allowedAuthOrigins?: string[]
  authentication: 'anonymous' | 'feishu-test'
  [key: string]: unknown
}

/**
 * Decide whether a package embeds, and therefore requires, the mandatory-update policy.
 * macOS and Linux packages embed it only when signed and the product ships updates; Windows packages always do.
 * @param platform Target platform.
 * @param unsigned Whether the package is a local unsigned build.
 * @returns Whether packaging must resolve the selected policy origin.
 */
export function desktopPackageRequiresPolicy(platform: 'win32' | 'darwin' | 'linux', unsigned: boolean): boolean

/**
 * Resolve policy settings before artifact preparation or signing.
 * @param environment File-owned release settings; only the selected origin is required.
 * @returns Policy metadata with deployment-selected origin and authentication.
 */
export function resolveDesktopPolicyEnvironment(environment: NodeJS.ProcessEnv): DesktopPolicyEnvironment
