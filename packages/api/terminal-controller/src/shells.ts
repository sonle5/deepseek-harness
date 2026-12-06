/** Shell selection and executable verification use the target execution provider. */
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { TerminalShell } from './types.ts'

/** The part of the execution provider shell selection reads: a default shell, and executable verification for it. */
export type ShellRuntime = Pick<SubprocessRuntime, 'resolveExecutable' | 'terminalEnvironment'>

/**
 * Account shells that refuse a login instead of starting one, such as `/usr/sbin/nologin` for a service account.
 * They are executable, so `resolveExecutable` accepts them, but a terminal started on one prints its notice and
 * exits before the first prompt: the Client shows `Process exited (1)` and nothing else.
 */
const NON_INTERACTIVE = new Set(['nologin', 'false'])

/**
 * Whether `path` can host an interactive terminal rather than refusing one and exiting; case and `.exe` are ignored.
 * @param path - executable name or full path to inspect.
 * @returns true for a shell that starts a session, false for one that only refuses logins.
 */
export function hostsInteractiveSession(path: string): boolean {
  return !NON_INTERACTIVE.has(shellKind(path))
}

/**
 * Resolve the configured shell or the execution environment's default shell.
 * An explicit profile is used as given, since the operator chose it. Without one, the platform fallback applies only
 * when the environment declares no default shell.
 * @param subprocess - target execution provider.
 * @param configured - optional profile overriding the environment's default shell.
 * @param signal - resolution cancellation.
 * @returns one verified shell; a declared default that cannot resolve rejects.
 * @throws RemoteError `terminal/non-interactive-shell` when no profile is configured and the declared default only
 * refuses logins (`nologin` or `false`, as for a service account); the operator sets `terminal-controller.shell`.
 */
export async function resolveShell(
  subprocess: ShellRuntime, configured: TerminalShell | undefined, signal: AbortSignal,
): Promise<TerminalShell> {
  let shell = configured
  if (shell === undefined) {
    const environment = await subprocess.terminalEnvironment(signal)
    const declared = environment.defaultShell ?? (environment.platform === 'windows' ? 'cmd.exe' : '/bin/sh')
    if (!hostsInteractiveSession(declared)) {
      throw new RemoteError('terminal/non-interactive-shell',
        `The account's default shell ${declared} refuses logins; set terminal-controller.shell in the profile configuration to an interactive shell such as /bin/bash`,
        { shell: declared })
    }
    shell = profile(declared)
  }
  const path = await subprocess.resolveExecutable(shell.path, undefined, signal)
  return { ...shell, path }
}

function profile(path: string): TerminalShell {
  const kind = shellKind(path)
  return { path, name: executableName(path), args: kind === 'cmd' ? [] : kind === 'pwsh' || kind === 'powershell' ? ['-NoLogo'] : ['-i'] }
}

/**
 * Find a discovered shell by executable name, ignoring letter case and `.exe`.
 * @param shells - verified shells in preference order.
 * @param name - executable name or path.
 * @returns the first matching shell.
 */
export function findShell(shells: readonly TerminalShell[], name: string): TerminalShell | undefined {
  const kind = shellKind(name)
  return shells.find(shell => shellKind(shell.path) === kind)
}

function executableName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

function shellKind(path: string): string {
  return executableName(path).toLowerCase().replace(/\.exe$/u, '')
}

/**
 * List verified candidates after the configured or environment-default shell, one per executable name ignoring case and `.exe`.
 * PATH lookup can reach the default through another directory, such as `/usr/bin/bash` for `/bin/bash` on merged-`/usr` systems.
 * A candidate that only refuses logins (`nologin`, `false`) is not offered, so no Client can select one.
 * Discovery rejects like {@link resolveShell} when the default shell refuses logins and no profile is configured.
 * @param subprocess - target execution provider.
 * @param configured - optional default profile.
 * @param candidates - executable names or paths permitted for shell selection.
 * @param signal - discovery cancellation.
 * @returns installed shells with the default first, keeping the earliest entry per name; transport failures reject.
 */
export async function discoverShells(
  subprocess: ShellRuntime, configured: TerminalShell | undefined,
  candidates: readonly string[], signal: AbortSignal,
): Promise<TerminalShell[]> {
  const preferred = await resolveShell(subprocess, configured, signal)
  const found = await Promise.all(candidates.filter(hostsInteractiveSession).map(async (candidate) => {
    try { return await resolveShell(subprocess, profile(candidate), signal) }
    catch (error) {
      if (typeof error === 'object' && error !== null
        && 'name' in error && error.name === 'SubprocessExecutableNotFoundError') return undefined
      throw error
    }
  }))
  const shells = new Map<string, TerminalShell>()
  for (const shell of [preferred, ...found]) {
    if (shell === undefined) continue
    const kind = shellKind(shell.path)
    if (!shells.has(kind)) shells.set(kind, shell)
  }
  return [...shells.values()]
}
