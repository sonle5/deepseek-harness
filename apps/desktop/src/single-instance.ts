/** Electron single-instance ownership before any Desktop profile lifecycle begins. */

/** Minimal Electron application operations needed for instance ownership. */
export interface DesktopSingleInstanceApplication {
  requestSingleInstanceLock(data?: Record<string, string>): boolean
  quit(): void
  on(event: 'second-instance', listener: (event: unknown, argv: string[], cwd: string, data: unknown) => void): unknown
}

/**
 * Claim the process-lifetime Desktop lock and route later launches to the owner.
 * @param application - Electron application singleton.
 * @param focusOwner - focus or recreate the primary window after a later launch, given that launch's command line and AppImage identity.
 * @param launch - Optional AppImage identity forwarded to the owner.
 * @returns true only in the process that may access the Desktop profile.
 */
export function claimDesktopSingleInstance(
  application: DesktopSingleInstanceApplication,
  focusOwner: (argv: readonly string[], data: unknown) => void,
  launch?: Record<string, string>,
): boolean {
  if (!(launch ? application.requestSingleInstanceLock(launch) : application.requestSingleInstanceLock())) {
    application.quit()
    return false
  }
  application.on('second-instance', (_event, argv, _cwd, data) => { focusOwner(argv, data) })
  return true
}
